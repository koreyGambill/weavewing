import * as Schema from "effect/Schema";
import { turns } from "./cases.ts";
import { openWorld, variants, type Call, type Variant } from "./world.ts";

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      variant: Schema.Literals(variants),
      turn: Schema.Int,
      ask: Schema.String,
      reply: Schema.String,
      reset: Schema.Boolean,
      failure: Schema.NullOr(Schema.String),
      calls: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          input: Schema.Unknown,
          text: Schema.String,
          isError: Schema.Boolean,
          wrote: Schema.Boolean,
        }),
      ),
    }),
  ),
);

export function readBaseline(trace: string) {
  return trace
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => decode(line));
}

export function prepareConversation(
  path: string,
  variant: Variant,
  from: number,
  baseline: ReturnType<typeof readBaseline>,
) {
  let world = openWorld(path, variant);
  const history: { ask: string; reply: string; calls: Call[]; goals?: string }[] = [];
  const context = [];
  const prior = baseline.filter((row) => row.variant === variant && row.turn < from);
  if (prior.length !== from - 1)
    throw new Error(`Expected turns 1 through ${from - 1} for ${variant}.`);
  for (const [index, row] of prior.entries()) {
    const turn = turns[index]!;
    if (row.turn !== index + 1 || row.ask !== turn.ask || row.reset !== !!turn.reset)
      throw new Error(`Mismatched baseline at ${variant} turn ${index + 1}.`);
    if (turn.reset) {
      history.length = 0;
      world = openWorld(path, variant, true);
    }
    const goals = world.goals(index === 0 || turn.reset === true);
    const calls = row.calls.map((call) => {
      const result = world.call(row.turn, call.name, call.input);
      if (
        result.text !== call.text ||
        result.wrote !== call.wrote ||
        result.isError !== call.isError
      )
        throw new Error(`Changed tool result at ${variant} turn ${row.turn}: ${call.name}.`);
      return result;
    });
    history.push({ ask: row.ask, reply: row.reply, calls, ...(goals && { goals }) });
    context.push({
      turn: row.turn,
      request: row.ask,
      reply: row.reply,
      finished: row.failure === null,
      evidence: calls.filter((call) => !call.name.startsWith("weave_")),
    });
  }
  return { world, history, context };
}
