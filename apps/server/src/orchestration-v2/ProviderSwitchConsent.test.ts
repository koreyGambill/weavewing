// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  CommandId,
  ComposerContextId,
  MessageId,
  ThreadId,
} from "@weave/contracts";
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
import { approvalNotAccepted, asClaimed } from "./ProviderSwitchConsent.ts";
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

  it.effect("plans a send with exactly the attachments and references claiming gives it", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const pendingId = createPendingAttachmentId("svg")!;
      NodeFS.mkdirSync(config.attachmentsDir, { recursive: true });
      NodeFS.writeFileSync(`${config.attachmentsDir}/${pendingId}.svg`, "<svg/>");
      // Uploaded without its extension and with an uppercase type, and referenced by the composer.
      const command = {
        type: "message.dispatch" as const,
        commandId: CommandId.make("consent-svg"),
        threadId,
        messageId: MessageId.make("message:consent-svg"),
        text: "Draw this",
        attachments: [
          {
            type: "file" as const,
            id: ChatAttachmentId.make(pendingId),
            name: "icon",
            mimeType: "IMAGE/SVG+XML",
            sizeBytes: 6,
          },
        ],
        context: {
          version: 1 as const,
          records: [
            {
              version: 1 as const,
              contextId: ComposerContextId.make("ctx_icon"),
              kind: "file" as const,
              label: "icon",
              attachmentId: pendingId,
              name: "icon",
              mimeType: "IMAGE/SVG+XML",
              sizeBytes: 6,
            },
          ],
        },
        origin: { kind: "user" as const },
        createdBy: "user" as const,
        creationSource: "web" as const,
        dispatchMode: { type: "start_immediately" as const },
      };
      const planned = yield* asClaimed(command);
      let sent: unknown;
      yield* dispatchClaimingUploads(
        command,
        (claimed) =>
          Effect.sync(() => {
            sent = claimed;
          }).pipe(
            Effect.andThen(
              Effect.fail(
                new OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "Stop after claiming.",
                }),
              ),
            ),
          ),
        approvalNotAccepted(command.commandId),
      ).pipe(Effect.ignore);
      // Each claim draws a fresh ID of the same shape, so IDs are compared by their thread prefix.
      const shape = (value: unknown) =>
        JSON.parse(
          JSON.stringify(value).replaceAll(
            new RegExp(`${threadId}-[0-9a-f-]{36}`, "g"),
            "<claimed>",
          ),
        );
      assert.include(JSON.stringify(sent), "icon.svg");
      assert.deepEqual(shape(planned), shape(sent));
    }),
  );
});
