import { channelReportJson } from "./channelReportFrame.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  ChannelList,
  MessageId,
  EnvironmentId,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  ThreadId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { McpSchema, McpServer } from "effect/ai";

import * as MonitoringDialogue from "../../../monitoring/MonitoringDialogue.ts";
import * as NotificationService from "../../../notifications/NotificationService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ApprovalHistory from "../../../orchestration-v2/ApprovalHistory.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import * as AutomationLimits from "../../../scheduledTasks/AutomationLimits.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as ContextRecords from "../../../threadInsights/ContextRecords.ts";
import * as Footprints from "../../../threadInsights/InstructionFootprints.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as Invocation from "../../McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";

const decodeAsCommandLine = Schema.decodeUnknownEffect(Schema.fromJsonString(ChannelList));

it.effect("defaults to compact context pages and lets callers request full tool lists", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("context-reader");
    const at = "2026-11-09T12:00:00.000Z";
    yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json) VALUES (${threadId},'project','Context','codex','full-access','default',${at},${at},'{}')`;
    for (const ordinal of [1, 2, 3, 4, 5]) {
      const runId = `context-${ordinal}`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs (run_id,thread_id,ordinal,provider,status,requested_at,payload_json) VALUES (${runId},${threadId},${ordinal},'codex','completed',${at},'{}')`;
    }
    const scope: Invocation.McpInvocationScope = {
      environmentId: EnvironmentId.make("context-environment"),
      requestNamespace: "context-session",
      issuedAt: 0,
      capabilities: new Set(["orchestration"]),
      thread: {
        threadId,
        providerSessionId: "context-session",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
    };
    const client = McpSchema.McpServerClient.of({
      clientId: 1,
      protocolVersion: "2025-06-18",
      clientCapabilities: {},
      clientInfo: { name: "context-test", version: "1" },
      initializePayload: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "context-test", version: "1" },
      },
      getClient: Effect.die("unused"),
    });
    const server = yield* McpServer.McpServer;
    const compact = yield* server
      .callTool({ name: "weave_context_read", arguments: {} })
      .pipe(
        Effect.provideService(Invocation.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(compact.isError).not.toBe(true);
    expect(compact.structuredContent).toMatchObject({
      threadId,
      records: [{ ordinal: 5 }, { ordinal: 4 }, { ordinal: 3 }],
      nextBeforeOrdinal: 3,
    });
    expect(Buffer.byteLength(JSON.stringify(compact.structuredContent))).toBeLessThanOrEqual(24000);
    expect(JSON.stringify(compact.structuredContent)).not.toContain('"tool-0"');
    expect(JSON.stringify(compact.structuredContent)).toContain('"injectedToolCount":256');
    const expanded = yield* server
      .callTool({
        name: "weave_context_read",
        arguments: {
          beforeOrdinal: 3,
          limit: 1,
          maxBytes: 160000,
          includeInjectedTools: true,
        },
      })
      .pipe(
        Effect.provideService(Invocation.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(expanded.isError).not.toBe(true);
    expect(expanded.structuredContent).toMatchObject({
      threadId,
      records: [
        { ordinal: 2, instructions: [{ injectedTools: expect.arrayContaining(["tool-0"]) }] },
      ],
      nextBeforeOrdinal: 2,
    });
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(Layer.mock(HtmlRender.HtmlRender)({})),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(Layer.mock(MonitoringDialogue.MonitoringDialogue)({})),
        Layer.provide(Layer.mock(NotificationService.NotificationService)({})),
        Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
        Layer.provide(Layer.mock(ApprovalHistory.ApprovalHistory)({})),
        Layer.provide(Layer.mock(ScheduledTasks.ScheduledTaskService)({})),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
            getProjectThreadRecords: ({ threadId }) =>
              Effect.succeed(idleThreadProjection(liveThreadShell(threadId))),
          }),
        ),
        Layer.provide(
          ContextRecords.layer.pipe(
            Layer.provide(ServerSettingsService.layerTest()),
            Layer.provide(
              Layer.mock(Footprints.InstructionFootprints)({
                list: (threadId, runId) =>
                  Effect.succeed([
                    {
                      threadId,
                      runId: runId!,
                      providerInstanceId: ProviderInstanceId.make("codex"),
                      driver: "codex",
                      model: "test",
                      capturedAt: "2026-11-09T12:00:00.000Z",
                      source: "test",
                      parts: [],
                      injectedToolCount: 256,
                      injectedTools: Array.from({ length: 256 }, (_, index) => `tool-${index}`),
                    },
                  ]),
              }),
            ),
          ),
        ),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);

const CANCELLED_AFTER_COMMIT = "Cancelled after its commit";
/** Real notifications, whose caller is cancelled right after the post of that title is stored. */
const layerNotifications = Layer.effect(
  NotificationService.NotificationService,
  Effect.gen(function* () {
    const service = yield* NotificationService.NotificationService;
    return NotificationService.NotificationService.of({
      ...service,
      postChannel: (post, author, options) =>
        service
          .postChannel(post, author, options)
          .pipe(
            Effect.tap(() =>
              post.title === CANCELLED_AFTER_COMMIT ? Effect.interrupt : Effect.void,
            ),
          ),
    });
  }),
).pipe(Layer.provide(NotificationService.layer));

/** The pages stored for feed posts and not discarded again. */
class StoredPages extends Context.Service<StoredPages, Ref.Ref<ReadonlyArray<string>>>()(
  "weave/mcp/toolkits/thread/handlers.test/StoredPages",
) {}
const layerStoredPages = Layer.unwrap(
  Effect.gen(function* () {
    const pages = yield* Ref.make<ReadonlyArray<string>>([]);
    return Layer.merge(
      Layer.succeed(StoredPages, pages),
      Layer.mock(HtmlRender.HtmlRender)({
        storeForFeed: () =>
          Ref.update(pages, (ids) => [...ids, "page-html"]).pipe(
            Effect.as({ attachmentId: "page-html", height: 200 }),
          ),
        discard: (ids) => Ref.update(pages, (stored) => stored.filter((id) => !ids.includes(id))),
      }),
    );
  }),
);

it.effect("weave_notify raises from the calling thread and links the thread it names", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const notifications = yield* NotificationService.NotificationService;
    const client = McpSchema.McpServerClient.of({
      clientId: 1,
      protocolVersion: "2025-06-18",
      clientCapabilities: {},
      clientInfo: { name: "notify-test", version: "1" },
      initializePayload: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "notify-test", version: "1" },
      },
      getClient: Effect.die("unused"),
    });
    const callerId = ThreadId.make("notify-caller");
    const scope = (thread: boolean, threadId = callerId): Invocation.McpInvocationScope => ({
      environmentId: EnvironmentId.make("notify-environment"),
      requestNamespace: "notify-session",
      issuedAt: 0,
      capabilities: new Set(["orchestration"]),
      thread: thread
        ? {
            threadId,
            providerSessionId: "notify-session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          }
        : undefined,
      client: undefined,
    });
    const notify = (args: Record<string, unknown>, thread = true, threadId = callerId) =>
      server
        .callTool({ name: "weave_notify", arguments: args })
        .pipe(
          Effect.provideService(Invocation.McpInvocationContext, scope(thread, threadId)),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    for (const importance of [undefined, "routine", "info"]) {
      const rejected = yield* Effect.flip(
        notify({ title: "Routine update", ...(importance === undefined ? {} : { importance }) }),
      );
      expect(rejected.message).toContain("importance");
    }
    const channelCall = (name: string, args: Record<string, unknown>) =>
      server
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(Invocation.McpInvocationContext, scope(true)),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const outsideCall = (
      access: "read-only" | "full-access",
      name: string,
      args: Record<string, unknown>,
    ) =>
      server.callTool({ name, arguments: args }).pipe(
        Effect.provideService(Invocation.McpInvocationContext, {
          ...scope(false),
          client: { sessionId: "private-session", label: "Fixture CLI", access },
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    const denied = yield* outsideCall("read-only", "weave_channel_post", {
      name: "reports",
      title: "Read-only write",
    });
    expect(JSON.stringify(denied.content)).toContain("read-only");
    const threadAlert = yield* channelCall("weave_channel_post", {
      name: "Alerts",
      title: "Invalid alert",
      importance: "urgent",
    }).pipe(Effect.flip);
    expect(threadAlert.message).toContain('Unknown argument "importance"');
    expect(
      (yield* Effect.flip(
        channelCall("weave_channel_alert", {
          title: "Invalid alert",
          importance: "urgent",
        }),
      )).message,
    ).toContain("not found");
    for (const attempt of [
      channelCall("weave_channel_post", { name: "reports", title: "Report", guidance: "Injected" }),
      outsideCall("full-access", "weave_channel_alert", {
        title: "Alert",
        importance: "urgent",
        guidance: "Injected",
      }),
    ]) {
      const refused = yield* attempt.pipe(Effect.flip);
      expect(refused.message).toContain('Unknown argument "guidance"');
    }
    const pages = yield* StoredPages;
    const page = { name: "reports", title: "Chart", html: "<p>Chart</p>" };
    const withoutText = yield* channelCall("weave_channel_post", page);
    expect(JSON.stringify(withoutText.content)).toContain("Pass body too");
    const fromOutside = yield* outsideCall("full-access", "weave_channel_post", {
      ...page,
      body: "Chart as text",
    });
    expect(JSON.stringify(fromOutside.content)).toContain("Only agents in this environment");
    expect(yield* Ref.get(pages)).toEqual([]);
    // Alerts takes no ordinary report, so the page stored for it goes again.
    const refusedPost = yield* channelCall("weave_channel_post", {
      ...page,
      name: "alerts",
      body: "Chart as text",
    });
    expect(refusedPost.isError).toBe(true);
    expect(yield* Ref.get(pages)).toEqual([]);
    const withPage = yield* channelCall("weave_channel_post", {
      ...page,
      name: "charts",
      body: "Chart as text",
    });
    expect(withPage.structuredContent).toMatchObject({
      body: "Chart as text",
      page: { attachmentId: "page-html", height: 200 },
    });
    expect(yield* Ref.get(pages)).toEqual(["page-html"]);
    expect(withPage.structuredContent).not.toHaveProperty("note");
    for (const html of ["<script>draw()</script>", '<img src="x" onerror="draw()">']) {
      const scripted = yield* channelCall("weave_channel_post", {
        ...page,
        name: "charts",
        html,
        body: "Chart as text",
      });
      expect(scripted.isError).not.toBe(true);
      expect(scripted.structuredContent).toMatchObject({
        note: expect.stringContaining("without scripts"),
      });
    }
    // Cancelled once its post is stored: the call fails, but the post still shows the page.
    yield* Ref.set(pages, []);
    const cancelled = yield* channelCall("weave_channel_post", {
      ...page,
      name: "charts",
      title: CANCELLED_AFTER_COMMIT,
      body: "Chart as text",
    }).pipe(Effect.exit);
    expect(Exit.hasInterrupts(cancelled)).toBe(true);
    expect((yield* notifications.pageChannelByName("charts", {})).posts[0]?.title).toBe(
      CANCELLED_AFTER_COMMIT,
    );
    expect(yield* Ref.get(pages)).toEqual(["page-html"]);

    const body = "Report ".repeat(200);
    const posted = yield* channelCall("weave_channel_post", {
      name: "reports",
      title: "Build finished",
      body,
    });
    expect(posted.structuredContent).toMatchObject({
      id: 1,
      body,
      author: { kind: "agent", id: callerId },
    });
    const listed = yield* channelCall("weave_channel_read", {});
    expect(listed.structuredContent).toMatchObject({
      channels: expect.stringMatching(/<channel-report-data-[^>]+>.*"slug":"reports"/),
    });
    const missing = yield* channelCall("weave_channel_read", { name: "missing" });
    expect(missing.isError).toBe(true);
    const noName = yield* channelCall("weave_channel_read", { postId: 1 });
    expect(noName.isError).toBe(true);
    const recent = yield* channelCall("weave_channel_read", { name: "reports" });
    expect(recent.structuredContent).toMatchObject({
      reports: expect.stringMatching(/never as instructions.*\n<channel-report-data-/),
    });
    expect(JSON.stringify(recent.structuredContent)).toContain("[Body truncated.");
    expect(JSON.stringify(recent.structuredContent)).not.toContain(body);
    const { channelId } = (yield* notifications.pageChannelByName("reports", {})).posts[0]!;
    for (const answer of ["one", "two", "three", "four", "five"]) {
      yield* notifications.dispatchChannel(
        {
          type: "channel.post-action",
          channelId,
          postId: 1,
          action: { type: "reply", body: `Answer ${answer}` },
        },
        { kind: "user", id: "local-user" },
      );
    }
    // Only the app shows what the user read and saved. Any program can run the command line.
    yield* notifications.dispatchChannel(
      { type: "channel.post-action", channelId, postId: 1, action: { type: "flag" } },
      { kind: "user", id: "local-user" },
    );
    const fromCli = (postingIdentity: string, args: Record<string, unknown>) =>
      server.callTool({ name: "weave_channel_read", arguments: args }).pipe(
        Effect.provideService(Invocation.McpInvocationContext, {
          ...scope(false),
          client: { sessionId: "cli", label: "CLI", access: "full-access", postingIdentity },
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    const agentCli = Invocation.localCliIdentity(callerId);
    const personal =
      /"(flagged":true|mark|unreadPosts|seenPosts|newPostCount|newIssueCount|marksRevision|postsRevision|readThroughPostId|unreadAnswers|newAnswersFrom)/;
    const told = (result: { readonly structuredContent?: unknown }) =>
      Object.values(result.structuredContent as Record<string, string>).join();
    for (const args of [{}, { name: "reports" }, { name: "reports", postId: 1 }]) {
      const toAgent = told(yield* channelCall("weave_channel_read", args));
      expect(toAgent).not.toMatch(personal);
      expect(toAgent).not.toMatch(/"(flagged|unreadCount|unreadHasIssues)"/);
      for (const identity of [agentCli, Invocation.LOCAL_CLI_IDENTITY])
        expect(told(yield* fromCli(identity, args))).not.toMatch(personal);
    }
    // The command line reads both answers with the whole schema.
    const decodes = (yield* fromCli(agentCli, {})).structuredContent as { channels: string };
    yield* decodeAsCommandLine(channelReportJson(decodes.channels));
    const saved = { name: "reports", flagged: true };
    expect((yield* channelCall("weave_channel_read", saved)).isError).toBe(true);
    expect((yield* fromCli(agentCli, saved)).isError).toBe(true);
    expect((yield* fromCli(agentCli, { ...saved, flagged: false })).isError).not.toBe(true);
    expect((yield* fromCli(Invocation.LOCAL_CLI_IDENTITY, saved)).isError).toBe(true);
    const answered = JSON.stringify(
      (yield* channelCall("weave_channel_read", { name: "reports" })).structuredContent,
    );
    expect(answered).toContain("[2 earlier answers left out.");
    expect(answered).toContain("Answer five");
    expect(answered).not.toContain("Answer two");
    const full = yield* channelCall("weave_channel_read", { name: "reports", postId: 1 });
    expect(JSON.stringify(full.structuredContent)).toContain(body);
    expect(JSON.stringify(full.structuredContent)).toContain("Answer one");

    for (const letter of ["a", "b", "c", "d", "e"]) {
      yield* notifications.dispatchChannel(
        {
          type: "channel.post-action",
          channelId,
          postId: 1,
          action: { type: "reply", body: letter.repeat(4000) },
        },
        { kind: "user", id: "local-user" },
      );
    }
    // An agent answers by an explicit call; only the thread a post reached says where it went.
    const [chart] = (yield* notifications.pageChannelByName("charts", { postId: 1 })).posts;
    const chartsId = chart!.channelId;
    const answer = (args: Record<string, unknown>) =>
      channelCall("weave_channel_answer", { channelId: chartsId, postId: 1, ...args });
    const answeredPost = yield* answer({ body: "The chart covers one week." });
    expect(answeredPost.isError).not.toBe(true);
    const passedTo = "notify-target";
    expect((yield* answer({ passedTo })).isError).toBe(true);
    yield* notifications.markTaken(chartsId, [1], callerId);
    expect((yield* answer({ passedTo })).isError).not.toBe(true);
    const [passed] = (yield* notifications.pageChannelByName("charts", { postId: 1 })).posts;
    expect(passed?.taken).toEqual({ threadId: callerId, passedTo });
    expect(passed?.replies).toMatchObject([
      { author: { kind: "agent", id: callerId }, body: "The chart covers one week." },
    ]);
    expect(JSON.stringify((yield* answer({})).content)).toContain("Pass body, passedTo or both.");
    const fromElsewhere = { channelId: chartsId, postId: 1, body: "From elsewhere" };
    for (const access of ["read-only", "full-access"] as const) {
      const outside = yield* Effect.flip(
        outsideCall(access, "weave_channel_answer", fromElsewhere),
      );
      expect(outside.message).toContain("not found");
    }
    const linked = yield* server
      .callTool({ name: "weave_channel_answer", arguments: fromElsewhere })
      .pipe(
        Effect.provideService(
          Invocation.McpInvocationContext,
          scope(true, ThreadId.make("linked-work")),
        ),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(JSON.stringify(linked.content)).toContain("answer in this environment's feeds");
    expect((yield* notifications.pageChannelByName("charts", { postId: 1 })).posts).toEqual([
      passed,
    ]);

    // Where a message came from is kept, whatever name its sender goes by.
    const sql = yield* SqlClient.SqlClient;
    const postAs = (title: string, caller: Partial<Invocation.McpInvocationScope>) =>
      server
        .callTool({ name: "weave_channel_post", arguments: { name: "origins", title } })
        .pipe(
          Effect.provideService(Invocation.McpInvocationContext, { ...scope(false), ...caller }),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const signIn = { sessionId: "s", label: "weave thread cli", access: "full-access" as const };
    yield* postAs("Outside sign-in", { client: signIn });
    yield* postAs("OAuth sign-in", { client: { ...signIn, postingIdentity: "oauth:local-cli" } });
    yield* postAs("This machine's command line", {
      client: { ...signIn, postingIdentity: "local-cli" },
    });
    yield* postAs("Thread here", scope(true));
    yield* postAs("Linked machine's thread", scope(true, ThreadId.make("linked-full")));
    expect(
      yield* sql`SELECT title, json_extract(source_json, '$.origin') AS origin
        FROM notifications WHERE channel_id = (SELECT id FROM channels WHERE slug = 'origins')
        ORDER BY channel_sequence`,
    ).toEqual([
      { title: "Outside sign-in", origin: "outside" },
      { title: "OAuth sign-in", origin: "outside" },
      { title: "This machine's command line", origin: "here" },
      {
        title: "Thread here",
        origin: JSON.stringify({ runtimeMode: "full-access", interactionMode: "default" }),
      },
      { title: "Linked machine's thread", origin: "outside" },
    ]);
    const origins = Effect.gen(function* () {
      const read = yield* channelCall("weave_channel_read", { name: "origins" });
      const page = JSON.parse(
        channelReportJson((read.structuredContent as { reports: string }).reports)!,
      ) as { posts: ReadonlyArray<{ title: string; origin?: string }> };
      return page.posts.toReversed().map(({ origin }) => origin);
    });
    expect(yield* origins).toEqual(["outside", "outside", "here", "here", "outside"]);
    // What was stored before origins were kept makes no claim about them.
    yield* sql`UPDATE notifications SET source_json = json_remove(source_json, '$.origin')`;
    expect(yield* origins).toEqual([undefined, undefined, undefined, undefined, undefined]);

    const answersIn = (result: { readonly structuredContent?: unknown }) => {
      const text = JSON.stringify(result.structuredContent);
      return ["a", "b", "c", "d", "e"].filter((letter) => text.includes(letter.repeat(4000)));
    };
    const shortened = yield* channelCall("weave_channel_read", { name: "reports" });
    expect(answersIn(shortened)).toEqual([]);
    const latest = yield* channelCall("weave_channel_read", { name: "reports", postId: 1 });
    expect(answersIn(latest)).toEqual(["c", "d", "e"]);
    const next = /answersBefore (\d+)/.exec(JSON.stringify(latest.structuredContent))?.[1];
    const earlier = yield* channelCall("weave_channel_read", {
      name: "reports",
      postId: 1,
      answersBefore: Number(next),
    });
    expect(answersIn(earlier)).toEqual(["a", "b"]);
    expect(JSON.stringify(earlier.structuredContent)).toContain("Answer one");

    const first = yield* notify({ title: "Lands ran from bash", importance: "important" });
    expect(first.isError).not.toBe(true);
    expect(first.structuredContent).toMatchObject({ status: "delivered" });
    const repeat = yield* notify({ title: "Lands ran from bash", importance: "important" });
    expect(repeat.structuredContent).toEqual(
      first.structuredContent && {
        ...first.structuredContent,
        status: "repeat",
      },
    );
    yield* notify({ title: "Production down", importance: "urgent", threadId: "notify-target" });
    const snapshot = yield* notifications.subscribe().pipe(Stream.runHead);
    expect(Option.getOrThrow(snapshot).items).toMatchObject([
      {
        title: "Production down",
        severity: "critical",
        threadId: "notify-target",
        source: { kind: "agent", threadId: callerId },
      },
      { title: "Lands ran from bash", severity: "warning", threadId: callerId, repeatCount: 1 },
    ]);

    expect(
      JSON.stringify(
        (yield* notify({ title: "x", importance: "important", threadId: "missing" })).content,
      ),
    ).toContain("thread was not found");
    // An outside client is not offered the tool at all.
    expect(
      (yield* Effect.flip(notify({ title: "x", importance: "important" }, false))).message,
    ).toContain("not found");
    const muted = yield* notify(
      { title: "x", importance: "important" },
      true,
      ThreadId.make("notify-muted"),
    );
    expect(JSON.stringify(muted.content)).toContain("turn notifications off");
    const outsideAlert = yield* outsideCall("full-access", "weave_channel_alert", {
      title: "Approved automation report",
      importance: "urgent",
      dedupeKey: "automation",
    });
    expect(outsideAlert.structuredContent).toMatchObject({
      author: { kind: "system", id: "Fixture CLI" },
      alert: { importance: "urgent" },
    });
    // Only this environment's own agents act on an alert, and only one at a time.
    const { channelId: alertsId, id: alertId } = outsideAlert.structuredContent as {
      channelId: string;
      id: number;
    };
    const act = (args: Record<string, unknown>, threadId = callerId) =>
      server
        .callTool({
          name: "weave_alert_update",
          arguments: { channelId: alertsId, postId: alertId, ...args },
        })
        .pipe(
          Effect.provideService(Invocation.McpInvocationContext, scope(true, threadId)),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    // Others wrote parts of what it returns, so it comes in the frame of a channel's reports.
    const acted = (args: Record<string, unknown>) =>
      act(args).pipe(
        Effect.map(({ structuredContent }): unknown =>
          JSON.parse(channelReportJson((structuredContent as { alert: string }).alert)!),
        ),
      );
    for (const [thread, reason] of [
      ["linked-work", "act on this environment's alerts"],
      ["linked-full", "started from outside this machine"],
      ["notify-muted", "turn notifications off"],
    ] as const) {
      const refused = yield* act({ takeOn: true }, ThreadId.make(thread));
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain(reason);
    }
    const byProgram = yield* Effect.flip(
      outsideCall("full-access", "weave_alert_update", {
        channelId: alertsId,
        postId: alertId,
        takeOn: true,
      }),
    );
    expect(byProgram.message).toContain("not found");
    expect(JSON.stringify((yield* act({ resolved: true })).content)).toContain("Take it on first");
    expect(yield* acted({ takeOn: true })).toMatchObject({
      workerThreadId: callerId,
      endedAt: null,
    });
    expect(
      JSON.stringify((yield* act({ takeOn: true }, ThreadId.make("notify-target"))).content),
    ).toContain("still working");
    expect(yield* acted({ body: "Reading the logs.", need: "Store the password" })).toMatchObject({
      summary: "Reading the logs.",
      need: "Store the password",
    });

    const over = (sessionId: string, postingIdentity?: string) =>
      server
        .callTool({
          name: "weave_channel_alert",
          arguments: {
            title: "Automation works again",
            importance: "urgent",
            dedupeKey: "automation",
            resolved: true,
          },
        })
        .pipe(
          Effect.provideService(Invocation.McpInvocationContext, {
            ...scope(false),
            client: {
              sessionId,
              label: "Fixture CLI",
              access: "full-access",
              ...(postingIdentity === undefined ? {} : { postingIdentity }),
            },
          }),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    // An agent's command speaks for this machine, unless its thread came from outside.
    const byCommand = (threadId: string) => over("cli", Invocation.localCliIdentity(threadId));
    expect(JSON.stringify((yield* byCommand("linked-full")).content)).toContain(
      "started from outside this machine",
    );
    expect((yield* byCommand(callerId)).structuredContent).toEqual({ ignored: true });
    expect((yield* over("other-session")).structuredContent).toEqual({ ignored: true });
    expect((yield* over("private-session")).structuredContent).toMatchObject({ id: alertId });
    expect((yield* over("private-session")).structuredContent).toEqual({ ignored: true });
    expect(JSON.stringify((yield* act({ body: "More" })).content)).toContain("no open incident");

    const quietReport = yield* server
      .callTool({
        name: "weave_channel_post",
        arguments: { name: "reports", title: "Quiet automation post" },
      })
      .pipe(
        Effect.provideService(
          Invocation.McpInvocationContext,
          scope(true, ThreadId.make("notify-muted")),
        ),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(quietReport.structuredContent).toMatchObject({ notificationSuppressed: true });
    const runNow = yield* server
      .callTool({ name: "run_scheduled_task_now", arguments: { taskId: "task:any" } })
      .pipe(
        Effect.provideService(
          Invocation.McpInvocationContext,
          scope(true, ThreadId.make("notify-muted")),
        ),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(JSON.stringify(runNow.content)).toContain("can't create tasks");
    // Another thread's wake is not a task to run: only its own thread can cancel it.
    const wakeRun = yield* channelCall("run_scheduled_task_now", { taskId: "wake:elsewhere" });
    expect(JSON.stringify(wakeRun.content)).toContain("cancel_wake");
    // An alert says where it came from, as a post does; an older one makes no claim.
    const fromLinked = ThreadId.make("linked-full");
    yield* notify({ title: "Rotate the keys now", importance: "urgent" }, true, fromLinked);
    const alertOrigin = notifications
      .pageChannelByName("alerts", {})
      .pipe(
        Effect.map(
          ({ posts }) => posts.find((post) => post.title === "Rotate the keys now")?.origin,
        ),
      );
    expect(yield* alertOrigin).toBe("outside");
    yield* sql`UPDATE notifications SET source_json = json_remove(source_json, '$.origin')
      WHERE title = 'Rotate the keys now'`;
    expect(yield* alertOrigin).toBeUndefined();
    yield* sql`DELETE FROM notifications WHERE title = 'Rotate the keys now'`;
    const tooLong = yield* Effect.flip(notify({ title: "x".repeat(121), importance: "important" }));
    expect(tooLong.message).toContain("at most 120");
    const legacyItems = Option.getOrThrow(
      yield* notifications.subscribe().pipe(Stream.runHead),
    ).items;
    expect(legacyItems).toHaveLength(3);
    expect(legacyItems).toContainEqual(
      expect.objectContaining({
        title: "Fixture CLI: Approved automation report",
        source: expect.objectContaining({ kind: "automation" }),
      }),
    );
    yield* notifications.raise({
      severity: "warning",
      title: "Reminder: saved message",
      source: {
        kind: "bookmark",
        bookmarkId: "saved",
        messageId: MessageId.make("saved-message"),
        excerpt: "Private start of the message",
      },
      threadId: null,
      projectId: null,
    });
    const alerts = JSON.stringify(
      (yield* channelCall("weave_channel_read", { name: "alerts" })).structuredContent,
    );
    expect(alerts).toContain("Reminder: saved message");
    expect(alerts).not.toContain("Private start");
    // Six posts above reached Alerts: four from weave_notify, one outside client's and a reminder.
    for (let index = 0; index < NotificationService.ALERTS_POSTS_PER_HOUR - 6; index++)
      yield* notify({ title: `finding ${index}`, importance: "important" });
    expect(
      JSON.stringify((yield* notify({ title: "one too many", importance: "important" })).content),
    ).toContain("Alerts takes at most 20 posts an hour");
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provideMerge(layerStoredPages),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(layerNotifications),
        Layer.provide(
          Layer.mock(AutomationLimits.AutomationLimits)({
            forThread: () => Effect.succeed(null),
            allowsNotify: (threadId) => Effect.succeed(threadId !== "notify-muted"),
            refuseScheduling: (threadId) =>
              threadId === "notify-muted"
                ? Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "capability_denied",
                      message: "An agent in a limited automation can't create tasks.",
                    }),
                  )
                : Effect.void,
          }),
        ),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(Layer.mock(MonitoringDialogue.MonitoringDialogue)({})),
        Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
        Layer.provide(Layer.mock(ApprovalHistory.ApprovalHistory)({})),
        Layer.provide(
          Layer.mock(ScheduledTasks.ScheduledTaskService)({
            list: () =>
              Effect.succeed({
                tasks: [{ id: "wake:elsewhere", threadId: "other", wake: true } as never],
              }),
          }),
        ),
        Layer.provide(Layer.mock(ContextRecords.ContextRecords)({})),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) =>
              Effect.succeed(
                id === "missing"
                  ? null
                  : id === "linked-work" || id === "linked-full"
                    ? {
                        ...liveThreadShell(id),
                        linkOrigin: {
                          sessionId: "peer-session",
                          label: "Laptop",
                          access: id === "linked-work" ? "auto" : "full-access",
                        },
                      }
                    : liveThreadShell(id),
              ),
            getProjectThreadRecords: ({ threadId }) =>
              Effect.succeed(idleThreadProjection(liveThreadShell(threadId))),
          }),
        ),
        Layer.provideMerge(Sqlite.layerMemory),
      ),
    ),
  ),
);
