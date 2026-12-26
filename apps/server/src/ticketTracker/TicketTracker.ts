import { type TicketData } from "@weave/contracts";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";
import { WingTools } from "../wingTools/WingTools.ts";
import { isBitwingKey } from "./bitwingKey.ts";

const State = Schema.Struct({
  name: Schema.String,
  label: Schema.String,
  order: Schema.Number,
  terminal: Schema.optional(Schema.Boolean),
});
const Ticket = Schema.Struct({
  id: Schema.String,
  title: Schema.NonEmptyString,
  workflow_key: Schema.String,
  workflow_version: Schema.Int.check(Schema.isGreaterThan(0)),
  workflow_state: Schema.String,
  workflow_metadata: State,
});
const Contract = Schema.Struct({
  obligations: Schema.Array(
    Schema.Struct({
      repository: Schema.String,
      stage: Schema.Struct({ key: Schema.String, title: Schema.optional(Schema.String) }),
      satisfied: Schema.Boolean,
      disposition: Schema.optional(Schema.String),
      run_id: Schema.optional(Schema.Number),
    }),
  ),
  runs: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      reason: Schema.optional(Schema.String),
      evidence: Schema.optional(
        Schema.Array(
          Schema.Struct({ kind: Schema.String, payload: Schema.optional(Schema.Unknown) }),
        ),
      ),
    }),
  ),
});
const Status = Schema.Struct({ ui: Schema.optional(Schema.String) });
const decodeTicket = Schema.decodeOption(Schema.fromJsonString(Ticket));
const decodeContract = Schema.decodeOption(Schema.fromJsonString(Contract));
const decodeStatus = Schema.decodeOption(Schema.fromJsonString(Status));

const TICKETS_KEPT = 256;

export class TicketTracker extends Context.Service<
  TicketTracker,
  {
    /** Null means the provider or ticket is unavailable. */
    readonly get: (key: string) => Effect.Effect<TicketData | null>;
    /** What the last lookup that found the ticket said, without looking again. Kept in memory. */
    readonly lastKnown: (key: string) => Effect.Effect<TicketData | null>;
    /** Reads only whether the ticket is closed, past the cache. Null when that is unavailable. */
    readonly isClosed: (key: string) => Effect.Effect<boolean | null>;
  }
>()("weave/ticketTracker/TicketTracker") {}

const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;
  const wingTools = yield* WingTools;
  const run = Effect.fn("TicketTracker.bitwing")(function* (args: ReadonlyArray<string>) {
    const bitwing = yield* wingTools.bitwingInvocation;
    if (bitwing === null) return null;
    return yield* processes
      .run({
        command: bitwing.command,
        args,
        ...(Object.keys(bitwing.env).length === 0 ? {} : { env: bitwing.env }),
        timeout: "5 seconds",
        maxOutputBytes: 1024 * 1024,
      })
      .pipe(Effect.orElseSucceed(() => null));
  });
  const readTicket = Effect.fn("TicketTracker.readTicket")(function* (key: string) {
    const result = yield* run(["ticket", "show", "-i", key, "-o", "json"]);
    if (result === null || result.code !== 0) return null;
    const decoded = decodeTicket(result.stdout);
    return Option.isNone(decoded) || decoded.value.id !== key ? null : decoded.value;
  });
  const lookup = Effect.fn("TicketTracker.lookup")(function* (
    key: string,
  ): Effect.fn.Return<TicketData | null> {
    const ticket = yield* readTicket(key);
    if (ticket === null) return null;
    const definition = yield* run(["ticket", "contract", "show", "-i", key, "-o", "json"]);
    const workflow = definition?.code === 0 ? decodeContract(definition.stdout) : Option.none();
    const status = yield* run(["serve", "status", "-o", "json"]);
    const server = status === null ? Option.none() : decodeStatus(status.stdout);
    // Bitwing's default UI port is also used when its optional local server is stopped.
    const base = Option.isSome(server) ? server.value.ui : undefined;
    if (base && !URL.canParse(base)) return null;
    const url = new URL(`/tasks/${key}`, base || "http://localhost:3200");
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.username = "";
    url.password = "";
    return {
      key,
      title: ticket.title,
      stage: ticket.workflow_metadata.label,
      terminal: ticket.workflow_metadata.terminal ?? false,
      url: url.href,
      ...(Option.isSome(workflow)
        ? {
            workflow: workflow.value.obligations.map((obligation) => {
              const run = workflow.value.runs.find((entry) => entry.id === obligation.run_id);
              const evidence = [
                obligation.disposition,
                run?.reason,
                ...(run?.evidence ?? []).map((entry) =>
                  entry.payload === undefined
                    ? entry.kind
                    : `${entry.kind}: ${JSON.stringify(entry.payload)}`,
                ),
              ]
                .filter(Boolean)
                .join(" · ");
              return {
                stage: `${obligation.repository} / ${obligation.stage.title || obligation.stage.key}`,
                done: obligation.satisfied,
                ...(evidence ? { evidence } : {}),
              };
            }),
          }
        : {}),
    };
  });
  const known = new Map<string, TicketData>();
  const cache = yield* Cache.make({
    capacity: TICKETS_KEPT,
    timeToLive: "30 seconds",
    lookup: (key: string) =>
      lookup(key).pipe(
        Effect.tap((ticket) =>
          Effect.sync(() => {
            if (ticket === null) return;
            known.delete(key);
            known.set(key, ticket);
            const [oldest] = known.keys();
            if (known.size > TICKETS_KEPT && oldest !== undefined) known.delete(oldest);
          }),
        ),
      ),
  });
  return TicketTracker.of({
    get: Effect.fn("TicketTracker.get")(function* (key) {
      if (!isBitwingKey(key)) return null;
      // Checked before the cache, so turning Bitwing off takes effect at once and caches nothing.
      if ((yield* wingTools.bitwingInvocation) === null) {
        known.clear();
        return null;
      }
      return yield* Cache.get(cache, key);
    }),
    lastKnown: Effect.fn("TicketTracker.lastKnown")((key) =>
      Effect.sync(() => known.get(key) ?? null),
    ),
    isClosed: Effect.fn("TicketTracker.isClosed")(function* (key) {
      const ticket = isBitwingKey(key) ? yield* readTicket(key) : null;
      return ticket === null ? null : (ticket.workflow_metadata.terminal ?? false);
    }),
  });
});

export const layer = Layer.effect(TicketTracker, make);
