import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, GoalCheckId, GroupId, ThreadId } from "@weave/contracts";
import { expect } from "e2e";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { WEAVE_HOME } from "../e2e.config.ts";
import { rpcClient } from "./scenarioRpc.ts";
import { SECOND_HOME, startSecondServer } from "./second-server.ts";
import { makeState, runPromise, test, WEB } from "./weave.ts";

const decodePairing = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);
const move = Effect.fn("scenario.moveWorkmapChecks")(
  function* (from: string, to: string, sourceId: string, destinationId: string) {
    const source = yield* rpcClient(WEAVE_HOME, from);
    const destination = yield* rpcClient(SECOND_HOME, to);
    for (const client of [source, destination]) {
      yield* client["server.updateSettings"]({ patch: { linkedEnvironmentsEnabled: true } });
    }
    const pairing = yield* makeState(SECOND_HOME).cli(["auth", "pairing", "create", "--json"]);
    const { credential } = yield* decodePairing(pairing.stdout);
    const peer = yield* source["peerLinks.link"]({
      url: to,
      pairingCode: credential,
      access: "approval-required",
    });
    const threadId = ThreadId.make(sourceId);
    const local = yield* destination["orchestration.getThreadProjection"]({
      threadId: ThreadId.make(destinationId),
    });
    const original = yield* source["orchestration.getThreadProjection"]({ threadId });
    const random = yield* SecureRandom.SecureRandom;
    const initiative = GroupId.make(yield* random.uuidV4());
    const goal = GroupId.make(yield* random.uuidV4());
    yield* source["groups.dispatch"]({
      commandId: CommandId.make(yield* random.uuidV4()),
      commands: [
        {
          type: "group.create",
          groupId: initiative,
          kind: "initiative",
          name: "Report exports",
          homeProjectId: original.thread.projectId,
        },
        { type: "membership.add", groupId: initiative, threadId },
        {
          type: "group.create",
          groupId: goal,
          kind: "goal",
          parentId: initiative,
          name: "Keep filtered rows private",
        },
        { type: "membership.add", groupId: goal, threadId },
        {
          type: "group.record-check",
          groupId: goal,
          checkId: GoalCheckId.make(yield* random.uuidV4()),
          expectedVersion: 0,
          check: {
            title: "Review exported columns",
            kind: "review",
            status: "passed",
            revision: "ad31a22",
            summary: "Hidden columns stayed out of the CSV.",
          },
        },
        {
          type: "group.record-check",
          groupId: goal,
          checkId: GoalCheckId.make(yield* random.uuidV4()),
          expectedVersion: 0,
          check: {
            title: "Legacy compatibility",
            kind: "test",
            status: "waived",
            reason: "The original export did not support the legacy reader.",
          },
        },
      ],
    });
    const moved = yield* source["orchestration.dispatchCommand"]({
      type: "thread.transfer",
      threadId,
      commandId: CommandId.make(yield* random.uuidV4()),
      destination: peer.environmentId,
      projectId: local.thread.projectId,
      workspace: "skip",
      nativeSession: "skip",
    });
    if (!moved.continuation) return yield* Effect.die("No destination thread");
    const back = yield* makeState(WEAVE_HOME).cli(["auth", "pairing", "create", "--json"]);
    const reverse = yield* destination["peerLinks.link"]({
      url: from,
      pairingCode: (yield* decodePairing(back.stdout)).credential,
      access: "approval-required",
    });
    const returned = yield* destination["orchestration.dispatchCommand"]({
      type: "thread.transfer",
      threadId: moved.continuation.threadId,
      commandId: CommandId.make(yield* random.uuidV4()),
      destination: reverse.environmentId,
      projectId: original.thread.projectId,
      workspace: "skip",
      nativeSession: "skip",
    });
    if (!returned.continuation) return yield* Effect.die("No return thread");
    return {
      threadId: returned.continuation.threadId,
      originId: reverse.environmentId,
      relayId: peer.environmentId,
    };
  },
  Effect.scoped,
  Effect.provide(NodeCrypto.layer),
);

test(
  "Transferred checks remain source evidence after starting local verification",
  WEB,
  async ({ weave, app, screen, browser }) => {
    const server = startSecondServer(app.baseUrl ?? "");
    try {
      const { host } = await server.ready;
      const second = makeState(SECOND_HOME).state;
      const source = await weave.thread({
        project: await weave.project("Source reports"),
        title: "Review the export",
        messages: ["Verify the export."],
      });
      const local = await second.thread({
        project: await second.project("Relay reports"),
        title: "Destination workspace",
        messages: [],
      });
      const moved = await runPromise(
        move(app.baseUrl ?? "", host, source.threadId, local.threadId),
      );
      await weave.open(moved);
      await expect(screen.getByRole("heading", "Review the export")).toBeVisible({
        timeout: 90000,
      });
      await browser.evaluate(`(async()=>{
     const {useToolSidebarStore}=await import('/src/toolSidebarStore.ts');
     useToolSidebarStore.getState().dispatch({type:"show",view:"work-map",section:"work-map:workmap"});
   })()`);
      await screen.getByRole("button", /Keep filtered rows private/).tap();
      await expect(screen.getByText("No local checks yet")).toBeVisible();
      const snapshots = browser.locator('summary:text-matches("^Checks from")');
      await expect(screen.getByText(/^Relayed by /)).toBeVisible();
      await expect(snapshots).toContainText(moved.originId.slice(-8));
      await expect(snapshots).toContainText(moved.relayId.slice(-8));
      await snapshots.focus();
      await browser.keyboard.press("Enter");
      await expect(screen.getByText(/Source only/)).toBeVisible();
      await browser.locator('summary:has-text("Review exported columns")').tap();
      await expect(screen.getByText("Hidden columns stayed out of the CSV.")).toBeVisible();
      await app.screenshot("source-only");
      await screen.getByRole("button", "Start with code checks").tap();
      await expect(screen.getByRole("button", "Code review Pending")).toBeVisible();
      await expect(screen.getByText("Hidden columns stayed out of the CSV.")).toBeVisible();
      await app.screenshot("local-pending");
    } finally {
      await server.stop();
    }
  },
);
