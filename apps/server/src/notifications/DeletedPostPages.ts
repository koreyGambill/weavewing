import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { actingFor, theServer } from "../profiles/callerHome.ts";
import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as NotificationService from "./NotificationService.ts";

/**
 * Removes the HTML files of deleted feed posts. The database lists a file when its post's deletion
 * commits, however the post went, and every deletion publishes the channel list. A file that could
 * not be removed stays listed for the next change or start.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fileSystem = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const notifications = yield* NotificationService.NotificationService;
    const removeListed = Effect.fn("DeletedPostPages.removeListed")(
      function* () {
        const rows = yield* sql<{
          attachment_id: string;
        }>`SELECT attachment_id FROM channel_page_removals`;
        for (const { attachment_id: attachmentId } of rows) {
          const path = resolveAttachmentPathById({ attachmentsDir, attachmentId });
          if (path !== null) yield* fileSystem.remove(path, { force: true });
          yield* sql`DELETE FROM channel_page_removals WHERE attachment_id = ${attachmentId}`;
        }
      },
      Effect.catch((cause) =>
        Effect.logWarning("Could not remove the pages of deleted feed posts", { cause }),
      ),
    );
    yield* notifications.subscribeChannels().pipe(
      Stream.runForEach(removeListed),
      actingFor(theServer("removes the files of deleted posts, whoever wrote them")),
      Effect.catch((cause) =>
        Effect.logWarning("Stopped removing the pages of deleted feed posts", { cause }),
      ),
      Effect.forkScoped,
    );
  }),
);
