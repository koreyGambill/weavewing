import {
  BITWING_TICKET_LIST_LIMIT,
  BitwingError,
  type BitwingGroup,
  type BitwingGroupList,
  type BitwingTicketDetail,
  type BitwingTicketInput,
  type BitwingTicketList,
  type BitwingTicketListInput,
  type BitwingTicketSummary,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ProcessRunner from "../processRunner.ts";

/** The bitwing CLI to run, or null while Bitwing is off or missing, when nothing may run. */
export class BitwingExecutable extends Context.Service<
  BitwingExecutable,
  { readonly bitwingExecutable: Effect.Effect<string | null> }
>()("weave/bitwing/Bitwing/BitwingExecutable") {}

/** Resolves `bitwing` from the server's PATH; a missing CLI then reads as off. */
export const pathExecutableLayer = Layer.succeed(BitwingExecutable, {
  bitwingExecutable: Effect.succeed("bitwing"),
});

const ListedTicket = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
  labels: Schema.optional(Schema.Array(Schema.String)),
  group: Schema.optional(Schema.String),
  turn: Schema.optional(Schema.String),
  updated_at: Schema.String,
});
const ShownTicket = Schema.Struct({
  ...ListedTicket.fields,
  body: Schema.optional(Schema.String),
  created_at: Schema.String,
  workflow_metadata: Schema.optional(Schema.Struct({ label: Schema.String })),
  comments: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.Number,
        author: Schema.String,
        body: Schema.String,
        created_at: Schema.String,
      }),
    ),
  ),
});
interface TreeGroup {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly complete?: boolean | undefined;
  readonly updated_at: string;
  readonly tickets?: ReadonlyArray<{ readonly status: string }> | undefined;
  readonly groups?: ReadonlyArray<TreeGroup> | undefined;
}
const TreeGroup: Schema.Codec<TreeGroup> = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  status: Schema.String,
  complete: Schema.optional(Schema.Boolean),
  updated_at: Schema.String,
  tickets: Schema.optional(Schema.Array(Schema.Struct({ status: Schema.String }))),
  groups: Schema.optional(Schema.Array(Schema.suspend(() => TreeGroup))),
});
const decodeListedTicket = Schema.decodeUnknownEffect(ListedTicket);
const decodeShownTicket = Schema.decodeUnknownEffect(Schema.fromJsonString(ShownTicket));
const decodeTreeGroup = Schema.decodeUnknownEffect(TreeGroup);

const CLOSED_STATUSES = new Set(["done", "cancelled"]);
const failed = (cause: unknown) => new BitwingError({ reason: "failed", cause });

/** Bitwing prints one JSON value per line, and nothing for an empty result. */
const parseLines = (stdout: string) =>
  Effect.try({
    try: () =>
      stdout
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line): unknown => JSON.parse(line)),
    catch: failed,
  });

const summary = (ticket: typeof ListedTicket.Type): BitwingTicketSummary => ({
  key: ticket.id,
  title: ticket.title,
  status: ticket.status,
  labels: ticket.labels ?? [],
  updatedAt: ticket.updated_at,
  ...(ticket.priority ? { priority: ticket.priority } : {}),
  ...(ticket.repo ? { repo: ticket.repo } : {}),
  ...(ticket.group ? { group: ticket.group } : {}),
  ...(ticket.turn ? { turn: ticket.turn } : {}),
});

function flattenGroups(
  groups: ReadonlyArray<TreeGroup>,
  parent: string | undefined,
): ReadonlyArray<BitwingGroup> {
  return groups.flatMap((group) => {
    const tickets = group.tickets ?? [];
    return [
      {
        key: group.id,
        title: group.title,
        status: group.status,
        complete: group.complete ?? false,
        ticketCount: tickets.length,
        openTicketCount: tickets.filter((ticket) => !CLOSED_STATUSES.has(ticket.status)).length,
        updatedAt: group.updated_at,
        ...(parent ? { parent } : {}),
      },
      ...flattenGroups(group.groups ?? [], group.id),
    ];
  });
}

/** Read-only queries over this server's Bitwing ledger, through its CLI. */
export class Bitwing extends Context.Service<
  Bitwing,
  {
    readonly tickets: (
      input: BitwingTicketListInput,
    ) => Effect.Effect<BitwingTicketList, BitwingError>;
    readonly ticket: (
      input: BitwingTicketInput,
    ) => Effect.Effect<BitwingTicketDetail, BitwingError>;
    readonly groups: () => Effect.Effect<BitwingGroupList, BitwingError>;
  }
>()("weave/bitwing/Bitwing") {}

const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;
  const executable = yield* BitwingExecutable;
  const run = Effect.fn("Bitwing.run")(function* (args: ReadonlyArray<string>) {
    const command = yield* executable.bitwingExecutable;
    if (command === null) return yield* new BitwingError({ reason: "off" });
    const result = yield* processes
      .run({
        command,
        args: [...args, "-o", "json"],
        timeout: "10 seconds",
        maxOutputBytes: 16 * 1024 * 1024,
      })
      .pipe(
        Effect.catchTags({
          ProcessSpawnError: (cause) => Effect.fail(new BitwingError({ reason: "off", cause })),
          ProcessStdinError: (cause) => Effect.fail(failed(cause)),
          ProcessOutputLimitError: (cause) => Effect.fail(failed(cause)),
          ProcessReadError: (cause) => Effect.fail(failed(cause)),
          ProcessTimeoutError: (cause) => Effect.fail(failed(cause)),
        }),
      );
    // Bitwing may have been turned off while the CLI ran; its answer must not outlive that.
    if ((yield* executable.bitwingExecutable) === null) {
      return yield* new BitwingError({ reason: "off" });
    }
    return result;
  });

  return Bitwing.of({
    tickets: Effect.fn("Bitwing.tickets")(function* (input) {
      const result = yield* run([
        "ticket",
        "list",
        ...(input.search?.trim() ? [`--search=${input.search.trim()}`] : []),
        ...(input.group ? [`--group=${input.group}`] : []),
        ...(input.includeClosed ? ["--all"] : []),
      ]);
      if (result.code !== 0) return yield* failed(result.stderr);
      const rows = yield* parseLines(result.stdout);
      const tickets = yield* Effect.forEach(rows.slice(0, BITWING_TICKET_LIST_LIMIT), (row) =>
        decodeListedTicket(row).pipe(Effect.mapError(failed)),
      );
      return { tickets: tickets.map(summary), total: rows.length };
    }),
    ticket: Effect.fn("Bitwing.ticket")(function* (input) {
      const result = yield* run(["ticket", "show", `--id=${input.key}`]);
      if (result.code !== 0) {
        return yield* result.stderr.includes("not found")
          ? new BitwingError({ reason: "not-found" })
          : failed(result.stderr);
      }
      const ticket = yield* decodeShownTicket(result.stdout).pipe(Effect.mapError(failed));
      if (ticket.id !== input.key) return yield* failed(`asked for ${input.key}, got ${ticket.id}`);
      return {
        ...summary(ticket),
        stage: ticket.workflow_metadata?.label ?? ticket.status.replaceAll("_", " "),
        body: ticket.body ?? "",
        createdAt: ticket.created_at,
        comments: (ticket.comments ?? []).map((comment) => ({
          id: comment.id,
          author: comment.author,
          body: comment.body,
          createdAt: comment.created_at,
        })),
      };
    }),
    groups: Effect.fn("Bitwing.groups")(function* () {
      const result = yield* run(["group", "tree"]);
      if (result.code !== 0) return yield* failed(result.stderr);
      const rows = yield* parseLines(result.stdout);
      const roots = yield* Effect.forEach(rows, (row) =>
        decodeTreeGroup(row).pipe(Effect.mapError(failed)),
      );
      return { groups: flattenGroups(roots, undefined) };
    }),
  });
});

export const layer = Layer.effect(Bitwing, make);
