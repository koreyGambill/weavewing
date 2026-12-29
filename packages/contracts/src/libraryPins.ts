import * as Schema from "effect/Schema";
import { IsoDateTime, MessageId, ThreadId } from "./baseSchemas.ts";
import { LibraryEntry, LibraryKind } from "./library.ts";
import { LinkLineRange } from "./links.ts";

/** Whatever the Library lists can be pinned, related threads too. */
export const LibraryPinKind = Schema.Literals([...LibraryKind.literals, "thread"]);
export type LibraryPinKind = typeof LibraryPinKind.Type;

const Address = Schema.String.check(Schema.isMaxLength(8_192));

/** The most pins one thread holds, and the most there are everywhere. */
export const LIBRARY_PINS_LIMIT = 200;

/** What a pin keeps of a thing, enough to name and open it when no search lists it. */
export const LibraryPinnedThing = Schema.Struct({
  /** The thing's key in the Library, by which it is pinned only once in a place. */
  key: Address,
  kind: LibraryPinKind,
  title: Schema.String,
  at: IsoDateTime,
  /** Where it was found, or the related thread itself. */
  threadId: ThreadId,
  messageId: Schema.optional(MessageId),
  artifactId: LibraryEntry.fields.artifactId,
  attachmentId: LibraryEntry.fields.attachmentId,
  target: Schema.optional(Address),
  range: Schema.optional(LinkLineRange),
});
export type LibraryPinnedThing = typeof LibraryPinnedThing.Type;

/** A thing the user keeps at the top of the Library. Personal: no agent reads or sets pins. */
export const LibraryPin = Schema.Struct({
  ...LibraryEntry.fields,
  kind: LibraryPinKind,
  pinId: Schema.String,
  /** The thread it is pinned in; null everywhere. */
  pinnedIn: Schema.NullOr(ThreadId),
  pinnedAt: IsoDateTime,
  /** Why it cannot be opened: its thread was deleted, or the document itself is no longer there. */
  gone: Schema.optional(Schema.Literals(["thread", "thing"])),
});
export type LibraryPin = typeof LibraryPin.Type;

/** One thread's pins and those everywhere, or without a thread only the latter. */
export const LibraryPinsListInput = Schema.Struct({ threadId: Schema.optional(ThreadId) });
export type LibraryPinsListInput = typeof LibraryPinsListInput.Type;

export const LibraryPinsUpdateInput = Schema.Union([
  /**
   * Pins a thing in a thread, or everywhere with null. It then has no other pin that would show
   * beside this one: everywhere replaces its pins in all threads.
   */
  Schema.TaggedStruct("pin", {
    thing: LibraryPinnedThing,
    pinnedIn: Schema.NullOr(ThreadId),
  }),
  Schema.TaggedStruct("unpin", { pinId: Schema.String }),
]);
export type LibraryPinsUpdateInput = typeof LibraryPinsUpdateInput.Type;

export class LibraryPinError extends Schema.TaggedError<LibraryPinError>()("LibraryPinError", {
  reason: Schema.Literals(["thread-not-found", "too-many", "storage"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "thread-not-found":
        return "This thread was not found or was deleted.";
      case "too-many":
        return `At most ${LIBRARY_PINS_LIMIT} things can be pinned in a thread, and as many everywhere. Unpin one first.`;
      case "storage":
        return "Could not read or change the pins.";
    }
  }
}
