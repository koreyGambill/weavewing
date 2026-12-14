import {
  BITWING_TICKET_LIST_LIMIT,
  BitwingError,
  BitwingGroupKey,
  BitwingTicketKey,
  type BitwingGroup,
  type BitwingGroupList,
  type BitwingGroupListInput,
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
import * as Semaphore from "effect/Semaphore";
import * as ProcessRunner from "../processRunner.ts";
import * as WingTools from "../wingTools/WingTools.ts";

const WorkflowState = Schema.Struct({
  label: Schema.String,
  turn: Schema.optional(Schema.String),
});
const ListedTicket = Schema.Struct({
  id: BitwingTicketKey,
  title: Schema.String,
  status: Schema.String,
  priority: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
  labels: Schema.optional(Schema.Array(Schema.String)),
  group: Schema.optional(BitwingGroupKey),
  turn: Schema.optional(Schema.String),
  workflow_metadata: Schema.optional(WorkflowState),
  updated_at: Schema.String,
});
const ShownTicket = Schema.Struct({
  ...ListedTicket.fields,
  body: Schema.optional(Schema.String),
  created_at: Schema.String,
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
  id: BitwingGroupKey,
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
const MAX_CONCURRENT_RUNS = 4;

/** The CLI vanished after detection; any other start failure is a real error. */
const isMissingCommand = (error: ProcessRunner.ProcessSpawnError) =>
  typeof error.cause === "object" &&
  error.cause !== null &&
  "code" in error.cause &&
  error.cause.code === "ENOENT";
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
  ...((ticket.turn ?? ticket.workflow_metadata?.turn)
    ? { turn: ticket.turn ?? ticket.workflow_metadata?.turn }
    : {}),
});

interface GroupCounts {
  readonly ticketCount: number;
  readonly openTicketCount: number;
}

/** Counts a group's tickets with its child groups', as `ticket list --group` lists them. */
function countTickets(group: TreeGroup): GroupCounts {
  const own = group.tickets ?? [];
  return (group.groups ?? []).map(countTickets).reduce(
    (total, child) => ({
      ticketCount: total.ticketCount + child.ticketCount,
      openTicketCount: total.openTicketCount + child.openTicketCount,
    }),
    {
      ticketCount: own.length,
      openTicketCount: own.filter((ticket) => !CLOSED_STATUSES.has(ticket.status)).length,
    },
  );
}

function flattenGroups(
  groups: ReadonlyArray<TreeGroup>,
  parent: string | undefined,
): ReadonlyArray<BitwingGroup> {
  return groups.flatMap((group) => {
    return [
      {
        key: group.id,
        title: group.title,
        status: group.status,
        complete: group.complete ?? false,
        ...countTickets(group),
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
    readonly groups: (
      input: BitwingGroupListInput,
    ) => Effect.Effect<BitwingGroupList, BitwingError>;
  }
>()("weave/bitwing/Bitwing") {}

const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;
  const wingTools = yield* WingTools.WingTools;
  // Each read is a process; a thread that mentions many tickets must not start them all at once.
  const permits = yield* Semaphore.make(MAX_CONCURRENT_RUNS);
  const run = Effect.fn("Bitwing.run")(function* (args: ReadonlyArray<string>) {
    // Weavewing's own copy runs only with the environment that pins its approved ledger.
    const invocation = yield* wingTools.bitwingInvocation;
    if (invocation === null) return yield* new BitwingError({ reason: "off" });
    const exit = yield* processes
      .run({
        command: invocation.command,
        args: [...args, "-o", "json"],
        ...(Object.keys(invocation.env).length === 0 ? {} : { env: invocation.env }),
        timeout: "10 seconds",
        maxOutputBytes: 16 * 1024 * 1024,
      })
      .pipe(
        Effect.catchTags({
          ProcessSpawnError: (cause) =>
            Effect.fail(
              new BitwingError({ reason: isMissingCommand(cause) ? "off" : "failed", cause }),
            ),
          ProcessStdinError: (cause) => Effect.fail(failed(cause)),
          ProcessOutputLimitError: (cause) => Effect.fail(failed(cause)),
          ProcessReadError: (cause) => Effect.fail(failed(cause)),
          ProcessTimeoutError: (cause) => Effect.fail(failed(cause)),
        }),
        Effect.exit,
      );
    // Only publish results from the copy and ledger that are still selected.
    const current = yield* wingTools.bitwingInvocation;
    if (
      current === null ||
      current.command !== invocation.command ||
      current.env.BITWING_DB !== invocation.env.BITWING_DB
    ) {
      return yield* new BitwingError({ reason: "off" });
    }
    return yield* exit;
  }, permits.withPermits(1));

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
        return yield* new RegExp(`\\bticket ${input.key} not found\\b`, "i").test(result.stderr)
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
    groups: Effect.fn("Bitwing.groups")(function* (input) {
      const result = yield* run(["group", "tree", ...(input.includeClosed ? ["--all"] : [])]);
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
