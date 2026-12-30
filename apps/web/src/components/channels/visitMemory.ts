import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { create } from "zustand";

/** Away for less than this, the user has only looked aside. */
const NEW_VISIT_AFTER_MS = 10_000;
const KEPT = "weave:channel-visit";
const KeptVisit = Schema.fromJsonString(
  Schema.Struct({
    leftAt: Schema.Number,
    marks: Schema.Array(Schema.Tuple([Schema.String, Schema.Array(Schema.Number)])),
  }),
);
const decodeKept = Schema.decodeUnknownOption(KeptVisit);
const encodeKept = Schema.encodeSync(KeptVisit);

type Marks = ReadonlyMap<string, ReadonlySet<number>>;

/**
 * The marks as unread that each channel already had when this visit began. A later one, made here or
 * on another device, is held back: its post may still be on screen, so seeing it says nothing. On the
 * next visit it counts like any other. This goes by the channels, since a post may not be loaded.
 *
 * A reload does not end a visit, so `storage` keeps it for the next page. Without one it does.
 */
export function visitMemory(storage: () => Storage) {
  const read = () => {
    try {
      return storage().getItem(KEPT);
    } catch {
      return null;
    }
  };
  // Unlike `performance.now()` alone, this goes on over a reload.
  const clock = () => performance.timeOrigin + performance.now();
  const kept = Option.getOrNull(decodeKept(read()));
  let leftAt = kept?.leftAt ?? null;
  const useMarks = create<{ marks: Marks }>()(() => ({
    marks: new Map(kept?.marks.map(([key, held]) => [key, new Set(held)])),
  }));
  return {
    useMarks,
    leave: () => {
      leftAt ??= clock();
      const marks = [...useMarks.getState().marks].map(([key, held]) => [key, [...held]] as const);
      try {
        storage().setItem(KEPT, encodeKept({ leftAt, marks }));
      } catch {
        // A full or forbidden storage only means that a reload begins a new visit.
      }
    },
    arrive: () => {
      if (leftAt !== null && clock() - leftAt > NEW_VISIT_AFTER_MS)
        useMarks.setState({ marks: new Map() });
      leftAt = null;
    },
  };
}
