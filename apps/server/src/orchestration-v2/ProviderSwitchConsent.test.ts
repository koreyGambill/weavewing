// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ChatAttachmentId, CommandId, MessageId, ThreadId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { createPendingAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { ThreadWorkspace } from "../threadWorkspace/ThreadWorkspace.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import { OrchestratorDispatchError } from "./Orchestrator.ts";
import { approvalNotAccepted } from "./ProviderSwitchConsent.ts";
import { dispatchClaimingUploads } from "./ThreadMessageIntake.ts";

const layerTest = Layer.mergeAll(
  CommandReceiptStore.layer.pipe(Layer.provide(Sqlite.layerMemory)),
  DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  Layer.mock(ThreadWorkspace)({}),
).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "weave-switch-consent-" })),
  Layer.provideMerge(NodeServices.layer),
);

const threadId = ThreadId.make("thread-consent-upload");

/**
 * Claims one upload for an approved send that fails without saying whether it was recorded, and
 * returns how many claimed copies the send left behind.
 */
const failApprovedSend = (commandId: CommandId) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const claimedCopies = () =>
      NodeFS.readdirSync(config.attachmentsDir).filter((name) => name.startsWith(`${threadId}-`))
        .length;
    const pendingId = createPendingAttachmentId()!;
    NodeFS.mkdirSync(config.attachmentsDir, { recursive: true });
    NodeFS.writeFileSync(`${config.attachmentsDir}/${pendingId}.png`, new Uint8Array([1]));
    const before = claimedCopies();
    const command = {
      type: "message.dispatch" as const,
      commandId,
      threadId,
      messageId: MessageId.make(`message:${commandId}`),
      text: "Switch",
      attachments: [
        {
          type: "image" as const,
          id: ChatAttachmentId.make(pendingId),
          name: "upload.png",
          mimeType: "image/png",
          sizeBytes: 1,
        },
      ],
      origin: { kind: "user" as const },
      createdBy: "user" as const,
      creationSource: "web" as const,
      dispatchMode: { type: "start_immediately" as const },
    };
    yield* dispatchClaimingUploads(
      command,
      () =>
        Effect.fail(
          new OrchestratorDispatchError({
            commandId,
            commandType: command.type,
            cause: "The approved send failed.",
          }),
        ),
      approvalNotAccepted(commandId),
    ).pipe(Effect.ignore);
    return claimedCopies() - before;
  });

it.layer(layerTest)("approved provider switch uploads", (it) => {
  it.effect("releases claimed copies when a failed approved send recorded nothing", () =>
    Effect.gen(function* () {
      assert.equal(yield* failApprovedSend(CommandId.make("consent-unrecorded")), 0);
    }),
  );

  it.effect("keeps claimed copies when the failed approved send was recorded", () =>
    Effect.gen(function* () {
      const commandId = CommandId.make("consent-recorded");
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      yield* receipts.insertIfAbsent({
        commandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });
      assert.equal(yield* failApprovedSend(commandId), 1);
    }),
  );
});
