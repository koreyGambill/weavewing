import type {
  InstructionFootprint,
  ThreadContextGetInput,
  ThreadContextRead,
  ThreadContextResult,
  ThreadId,
  TurnContextRecord,
} from "@t3tools/contracts";

import { RUN_STATUS_LABELS } from "../timeline/threadTimeline.logic";
import { formatCount, LOAD_KIND_LABELS } from "./threadInspect.logic";

/** Runs per page, the same as web. */
const CONTEXT_PAGE_SIZE = 5;
const LARGE_BYTES = 32_000;

/** One page of context records. Tool names are left out; the snapshot still carries their count. */
export function contextRequest(
  beforeOrdinal: number | null,
): Omit<ThreadContextGetInput, "threadId"> {
  return {
    limit: CONTEXT_PAGE_SIZE,
    includeInjectedTools: false,
    ...(beforeOrdinal === null ? {} : { beforeOrdinal }),
  };
}

/**
 * Whether an answer is the page that was asked for. A server that ignores `beforeOrdinal`
 * answers with the latest runs, which must not be shown as an older page.
 */
export function contextPageMatches(
  answer: Pick<ThreadContextResult, "threadId" | "records">,
  threadId: ThreadId,
  beforeOrdinal: number | null,
) {
  return (
    answer.threadId === threadId &&
    (beforeOrdinal === null || answer.records.every((record) => record.ordinal < beforeOrdinal))
  );
}

/** The cursor Older runs reads; null at the oldest page or when the cursor would not move back. */
export function olderContextCursor(
  answer: Pick<ThreadContextResult, "nextBeforeOrdinal">,
  beforeOrdinal: number | null,
) {
  const next = answer.nextBeforeOrdinal;
  return next !== null && (beforeOrdinal === null || next < beforeOrdinal) ? next : null;
}

const known = (value: number | null) => (value === null ? "?" : formatCount(value));
const plural = (count: number, one: string, many: string) =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

const USAGE_STATUS_LABELS: Record<TurnContextRecord["usageStatus"], string> = {
  complete: "Complete",
  partial: "Partial",
  unavailable: "Unavailable",
};

interface ContextPartRow {
  readonly key: string;
  readonly label: string;
  readonly size: string;
  readonly large: boolean;
}

interface ContextInstructionRow {
  readonly key: string;
  readonly source: string;
  readonly parts: ReadonlyArray<ContextPartRow>;
  /** Instruction files with their size at capture; paths are text only. */
  readonly files: ReadonlyArray<{
    readonly key: string;
    readonly path: string;
    readonly size: string;
  }>;
  readonly tools: string;
}

interface ContextReadRow {
  readonly key: string;
  readonly label: string;
  /** Kind, evidence, count and size, with the reason a read is flagged. */
  readonly meta: string;
  readonly flagged: boolean;
}

export interface ContextRecordRow {
  readonly key: string;
  readonly title: string;
  readonly model: string;
  readonly requestedAt: string;
  /** State, main counts, completeness, repeats and whether the record is partial. */
  readonly summary: string;
  readonly usage: string;
  readonly instructions: ReadonlyArray<ContextInstructionRow>;
  readonly reads: ReadonlyArray<ContextReadRow>;
}

function instructionRow(snapshot: InstructionFootprint, index: number): ContextInstructionRow {
  const count = snapshot.injectedToolCount ?? snapshot.injectedTools?.length;
  return {
    key: `${index}:${snapshot.capturedAt}`,
    source: snapshot.source,
    parts: snapshot.parts.map((part, partIndex) => ({
      key: `${partIndex}:${part.key}`,
      label: part.label,
      size: [
        plural(part.bytes, "byte", "bytes"),
        `~${plural(part.estimatedTokens, "token", "tokens")}`,
      ].join(" · "),
      large: part.bytes >= LARGE_BYTES,
    })),
    files: (snapshot.instructionSources ?? []).map((file, fileIndex) => ({
      key: `${fileIndex}:${file.path}`,
      path: file.path,
      size:
        file.bytes === null ? "Size unknown" : `${plural(file.bytes, "byte", "bytes")} at capture`,
    })),
    tools: [
      `Injected tools ${count === undefined ? "?" : formatCount(count)}`,
      snapshot.truncated ? "Partial" : null,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

function readRow(read: ThreadContextRead): ContextReadRow {
  const repeated = read.count > 1;
  const large = (read.outputBytes ?? 0) >= LARGE_BYTES;
  return {
    key: read.key,
    label:
      read.kind === "knowledge" && read.evidence === "inferred"
        ? "Watched shell command"
        : read.label,
    meta: [
      LOAD_KIND_LABELS[read.kind],
      read.evidence === "reported" ? "Reported" : "Inferred",
      plural(read.count, "read", "reads"),
      read.outputBytes === null
        ? "Output size unknown"
        : plural(read.outputBytes, "output byte", "output bytes"),
      repeated ? "Repeated" : null,
      large ? "Large" : null,
    ]
      .filter(Boolean)
      .join(" · "),
    flagged: repeated || large,
  };
}

export function contextRecordRow(record: TurnContextRecord): ContextRecordRow {
  const cachedPartial = record.cachedInputTokensStatus === "partial" ? " (partial)" : "";
  return {
    key: record.runId,
    title: `Run ${record.ordinal}`,
    model: record.model || "Model unknown",
    // Context records use the request timestamp even when a run never starts.
    requestedAt: record.startedAt,
    summary: [
      RUN_STATUS_LABELS[record.status],
      `${known(record.inputTokens)} in · ${known(record.outputTokens)} out`,
      USAGE_STATUS_LABELS[record.usageStatus],
      record.repeatedReads > 0 ? plural(record.repeatedReads, "repeat", "repeats") : null,
      record.truncated ? "Partial record" : null,
    ]
      .filter(Boolean)
      .join(" · "),
    usage: [
      `Billed input ${known(record.inputTokens)}`,
      `Cached ${known(record.cachedInputTokens)}${cachedPartial}`,
      `Output ${known(record.outputTokens)}`,
    ].join(" · "),
    instructions: record.instructions.map(instructionRow),
    reads: record.reads.map(readRow),
  };
}
