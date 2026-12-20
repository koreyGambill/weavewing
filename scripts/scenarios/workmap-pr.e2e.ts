import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, ThreadId } from "@weave/contracts";
import { expect } from "e2e";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import { WEAVE_HOME } from "../e2e.config.ts";
import { rpcClient } from "./scenarioRpc.ts";
import { runPromise, test, WEB } from "./weave.ts";

const link = Effect.fn("scenario.workmapLink")(
  function* (
    origin: string,
    id: string,
    remove: boolean,
    change = {
      number: 37,
      title: "Respect hidden columns",
      headBranch: "exports",
      baseBranch: "main",
      automatic: false,
    },
  ) {
    const client = yield* rpcClient(WEAVE_HOME, origin);
    const key = {
      host: "example.invalid",
      repository: "example/reports",
      number: change.number,
      threadId: ThreadId.make(id),
    };
    const uuid = Effect.flatMap(SecureRandom.SecureRandom, (r) => r.uuidV4());
    const commandId = CommandId.make(yield* uuid);
    if (remove) {
      yield* client["orchestration.dispatchCommand"]({
        ...key,
        type: "thread.pull-request.unlink",
        commandId,
      });
      return;
    }
    yield* client["orchestration.dispatchCommand"]({
      ...key,
      type: "thread.pull-request.link",
      commandId,
      url: `https://example.invalid/example/reports/pull/${change.number}`,
      source: change.automatic ? "stack" : "manual",
    });
    yield* client["orchestration.dispatchCommand"]({
      ...key,
      type: "thread.pull-request-link.sync",
      commandId: CommandId.make(yield* uuid),
      snapshot: {
        state: "open",
        title: change.title,
        headBranch: change.headBranch,
        baseBranch: change.baseBranch,
        isDraft: false,
        updatedAt: null,
        syncedAt: "2026-01-01T00:00:00.000Z",
      },
      stack: null,
    });
  },
  Effect.scoped,
  Effect.provide(NodeCrypto.layer),
);

test(
  "Work follows the linked change through reload and unlink",
  WEB,
  async ({ weave, app, screen, browser }) => {
    const project = await weave.project("Report exports");
    const thread = await weave.thread({
      project,
      title: "Handle hidden columns",
      messages: ["Check the export rules."],
    });
    const peer = await weave.thread({ project, title: "Separate audit", messages: [] });
    const origin = app.baseUrl ?? "";
    await runPromise(link(origin, thread.threadId, false));
    const open = async (seed: boolean) => {
      await weave.open(thread);
      await expect(screen.getByRole("heading", "Handle hidden columns")).toBeVisible({
        timeout: 60000,
      });
      await browser.evaluate(`(async()=>{
 const {appAtomRegistry}=await import('/src/rpc/atomRegistry.ts');
 const {groupEnvironment}=await import('/src/state/groups.ts');
 const {environmentThreadShells}=await import('/src/state/threads.ts');
 const {useToolSidebarStore}=await import('/src/toolSidebarStore.ts');
 const threadId=${JSON.stringify(thread.threadId)};
 const {environmentId,projectId}=appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom).find(t=>t.id===threadId);
 if(${seed}){
 const initiative=crypto.randomUUID(),goal=crypto.randomUUID();
 const result=await groupEnvironment.dispatch.run(appAtomRegistry,{environmentId,input:{commandId:crypto.randomUUID(),commands:[
 {type:'group.create',groupId:initiative,homeProjectId:projectId,kind:'initiative',name:'Export reliability'},
 {type:'membership.add',groupId:initiative,threadId},
 {type:'group.set-lead',groupId:initiative,threadId},
 {type:'group.create',groupId:goal,kind:'goal',parentId:initiative,name:'Review export filters'},
 {type:'membership.add',groupId:goal,threadId},
 {type:'membership.add',groupId:goal,threadId:${JSON.stringify(peer.threadId)}}
 ]}});
 if(result._tag==='Failure')throw new Error(String(result.cause));
 }
 useToolSidebarStore.getState().dispatch({type:'show',view:'work-map',section:'work-map:workmap'});
 })()`);
    };
    await open(true);
    await expect(screen.getByRole("group", "Thread flow")).toBeVisible();
    await expect(screen.getByRole("button", "Inspect goal checks")).toBeVisible();
    await app.screenshot("thread-flow");
    await expect(screen.getByText("Start checklist")).toBeVisible();
    await open(false);
    await expect(screen.getByText("Start checklist")).toBeVisible();
    await app.screenshot("suggestion");
    await screen.getByRole("tab", /Pull requests|PRs/).tap();
    await expect(screen.getByText("Respect hidden columns")).toBeVisible();
    await app.screenshot("linked");
    await screen.getByRole("button", "This project").tap();
    await expect(screen.getByRole("button", "This project")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await app.screenshot("project");
    await screen.getByRole("button", "This thread").tap();
    await runPromise(link(origin, thread.threadId, true));
    await expect(screen.getByText("No linked pull requests")).toBeVisible();
    await app.screenshot("unlinked");
    await runPromise(link(origin, peer.threadId, false));
    await open(false);
    await expect(screen.getByRole("button", /Review export filters/)).toBeVisible();
    await expect(screen.getByText("Start checklist")).not.toBeVisible();
    await app.screenshot("removed");
    await screen.getByRole("button", "Workmap view: Flow").tap();
    await screen.getByRole("menuitemradio", "List").tap();
    await screen.getByRole("button", /Review export filters/).tap();
    await expect(screen.getByRole("button", "Add check")).toBeVisible();
    await expect(
      browser.locator('[aria-label="Review export filters"] a:text-is("Separate audit")'),
    ).toHaveCount(0);
    await app.screenshot("thread-list");
    await screen.getByRole("button", "Workmap view: List").tap();
    await screen.getByRole("menuitemradio", "Flow").tap();
    for (const change of [
      {
        number: 41,
        title: "Unrelated change",
        headBranch: "unrelated",
        baseBranch: "main",
        automatic: false,
      },
      {
        number: 42,
        title: "Export foundations",
        headBranch: "foundation",
        baseBranch: "main",
        automatic: true,
      },
      {
        number: 43,
        title: "Filter the export",
        headBranch: "filter",
        baseBranch: "foundation",
        automatic: false,
      },
    ])
      await runPromise(link(origin, thread.threadId, false, change));
    await screen.getByRole("tab", /Pull requests|PRs/).tap();
    await expect(screen.getByText("Filter the export")).toBeVisible();
    await expect(screen.getByText("Export foundations")).toBeVisible();
    await expect(screen.getByText("Unrelated change")).not.toBeVisible();
    await app.screenshot("stack");
  },
);
