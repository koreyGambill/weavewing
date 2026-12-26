import * as Schema from "effect/Schema";

const Milliseconds = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60_000 }));
const when = {
  /** How long before this message it began, so that no clock of the phone is needed. */
  startedAgoMs: Milliseconds,
  durationMs: Milliseconds,
};

/** A plain struct drops fields it does not know without a word. This one refuses the message. */
const only = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Record(Schema.String, Schema.Unknown)
    .check(
      Schema.makeFilter((value) => Object.keys(value).every((key) => Object.hasOwn(fields, key))),
    )
    .pipe(Schema.decodeTo(Schema.Struct(fields)));

/** All the phone app may say about how fast it responds. */
export const PhoneTiming = Schema.Union([
  only({
    name: Schema.Literal("mobile.thread.open"),
    ...when,
    /** Whether the server sent the latest part of the thread anew or only what was missed. */
    loaded: Schema.Literals(["snapshot", "resumed"]),
  }),
  only({ name: Schema.Literals(["mobile.input.slow", "mobile.frame.long"]), ...when }),
]);
export type PhoneTiming = typeof PhoneTiming.Type;
