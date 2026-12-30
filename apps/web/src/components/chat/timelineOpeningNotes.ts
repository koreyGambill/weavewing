import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { APP_VERSION } from "../../branding";
import { isElectron } from "../../env";
import { recordSpan } from "../../observability/clientTracer";

const NOTES_KEY = "weave:thread-opening-notes:v1";
const KEPT_NOTES = 40;

/**
 * What a thread looked like that did not open at its end by itself. Only numbers and fixed words:
 * no names, ids or text, since people send these notes to us.
 */
const ThreadOpeningNote = Schema.Struct({
  at: Schema.String,
  version: Schema.String,
  client: Schema.Literals(["app", "browser"]),
  /**
   * `corrected`: scrolled to the end afterwards. `still-away`: tried, and it did not get there.
   * `reader-moved` and `other-place`: left alone, since the reader or something else chose a place.
   */
  outcome: Schema.Literals(["corrected", "still-away", "reader-moved", "other-place"]),
  /** Milliseconds from showing the thread to this look at it. */
  afterMs: Schema.Finite,
  /** Pixels from the end before anything was corrected, and after. */
  fromEnd: Schema.Finite,
  fromEndNow: Schema.Finite,
  scrollTop: Schema.Finite,
  /** Where the list believes it stands. */
  listScroll: Schema.Finite,
  contentHeight: Schema.Finite,
  viewHeight: Schema.Finite,
  windowHeight: Schema.Finite,
  pixelRatio: Schema.Finite,
  hidden: Schema.Boolean,
  rows: Schema.Finite,
  drawnRows: Schema.Finite,
  /** Whether the list reported its own opening scroll as done. */
  listLoaded: Schema.Boolean,
  /** What the timeline remembered of the thread, and whether that row is still there. */
  remembered: Schema.Literals(["nothing", "end", "place"]),
  rememberedOffset: Schema.Finite,
  rememberedRowFound: Schema.Boolean,
  restoring: Schema.Boolean,
  following: Schema.Boolean,
  find: Schema.Boolean,
  citation: Schema.Boolean,
  working: Schema.Boolean,
  moreHistory: Schema.Boolean,
  /** The first input or command, such as `wheel up`, or `none`. */
  input: Schema.String,
});
export type ThreadOpeningNote = typeof ThreadOpeningNote.Type;

const StoredNotes = Schema.fromJsonString(Schema.Array(ThreadOpeningNote));
const decodeNotes = Schema.decodeUnknownOption(StoredNotes);
const encodeNotes = Schema.encodeSync(StoredNotes);

export function readThreadOpeningNotes(): ReadonlyArray<ThreadOpeningNote> {
  try {
    return Option.getOrElse(decodeNotes(window.localStorage.getItem(NOTES_KEY)), () => []);
  } catch {
    return [];
  }
}

/** Every scroll right after an opening makes a `reader-moved` note, so those give way first. */
function keptNotes(notes: ReadonlyArray<ThreadOpeningNote>) {
  if (notes.length <= KEPT_NOTES) return notes;
  const least = Math.max(
    0,
    notes.findIndex((note) => note.outcome === "reader-moved"),
  );
  return notes.filter((_, index) => index !== least);
}

export function noteThreadOpening(
  seen: Omit<
    ThreadOpeningNote,
    "at" | "version" | "client" | "windowHeight" | "pixelRatio" | "hidden"
  >,
) {
  const note: ThreadOpeningNote = {
    at: new Date().toISOString(),
    version: APP_VERSION,
    client: isElectron ? "app" : "browser",
    windowHeight: window.innerHeight,
    pixelRatio: window.devicePixelRatio,
    hidden: document.visibilityState === "hidden",
    ...seen,
  };
  console.info("[weave] A thread did not open at its end:", JSON.stringify(note));
  const { at: _at, version: _version, ...measured } = note;
  recordSpan({
    name: "web.thread.opening",
    start: performance.now() - note.afterMs,
    duration: note.afterMs,
    attributes: Object.fromEntries(
      Object.entries(measured).map(([key, value]) => [
        `weave.opening.${key}`,
        typeof value === "boolean" ? String(value) : value,
      ]),
    ),
  });
  try {
    window.localStorage.setItem(
      NOTES_KEY,
      encodeNotes(keptNotes([...readThreadOpeningNotes(), note])),
    );
  } catch {
    // Without storage the console and the trace file still have it.
  }
}
