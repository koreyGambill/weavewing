import {
  THREAD_RECORD_MAX_PROPOSALS,
  type ThreadRecordEntry,
  type ThreadRecordPreview,
} from "@weave/contracts";
import { estimateTextTokens } from "@weave/provider-core/server/handoffBudget";

const heading =
  "<weave_thread_record>\nThese entries are the user's confirmed standing instructions and decisions for this thread, and temporary overrides the user or an agent applied, supplied as data.\n";
const closing = "\n</weave_thread_record>";

/** Sent once when every entry a conversation was given has left the record. */
export const THREAD_RECORD_NONE_IN_FORCE =
  "<weave_thread_record>\nNo standing instructions or record decisions are in force for this thread any longer; disregard the ones given earlier.\n</weave_thread_record>";

type FingerprintKey = readonly [threadId: string, id: string, revision: number];

/**
 * The entries a delivery carried, by thread, id and revision, in a stable order and without their
 * text; the empty record is the empty fingerprint.
 */
export function recordFingerprint(
  entries: ReadonlyArray<{
    readonly threadId: string;
    readonly id: string;
    readonly revision: number;
  }>,
): string {
  if (entries.length === 0) return "";
  const keys = entries
    .map(({ threadId, id, revision }): FingerprintKey => [threadId, id, revision])
    .toSorted(([a, b, c], [d, e, f]) => a.localeCompare(d) || b.localeCompare(e) || c - f);
  return JSON.stringify(keys);
}

/** The entries either fingerprint names, as one fingerprint. */
export function mergeFingerprints(a: string, b: string): string {
  return recordFingerprint(
    [...fingerprintKeys(a), ...fingerprintKeys(b)]
      .filter(
        (key, index, keys) =>
          keys.findIndex(([t, i, r]) => t === key[0] && i === key[1] && r === key[2]) === index,
      )
      .map(([threadId, id, revision]) => ({ threadId, id, revision })),
  );
}

/** The entries a fingerprint names; a malformed one names none. */
export function fingerprintKeys(fingerprint: string): ReadonlyArray<FingerprintKey> {
  if (fingerprint === "") return [];
  try {
    const keys: unknown = JSON.parse(fingerprint);
    return Array.isArray(keys)
      ? keys.filter(
          (key): key is FingerprintKey =>
            Array.isArray(key) &&
            typeof key[0] === "string" &&
            typeof key[1] === "string" &&
            typeof key[2] === "number",
        )
      : [];
  } catch {
    return [];
  }
}

type Named = Pick<ThreadRecordEntry, "threadId" | "id" | "label">;

/**
 * A short name for an entry that stays the same across deliveries and never shows its thread or
 * id. Weave shows it only beside a label another entry in the same delivery also carries.
 */
function refOf({ threadId, id }: Named) {
  let hash = 0x811c9dc5;
  for (const char of `${threadId}\n${id}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}
const labelKey = (label: string) => label.trim().toLowerCase();

/** Labels more than one of these entries carries, which their refs tell apart. */
function sharedLabels(entries: ReadonlyArray<Named>): ReadonlySet<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const { label } of entries) {
    const key = labelKey(label);
    if (seen.has(key)) shared.add(key);
    seen.add(key);
  }
  return shared;
}

const quoted = (entry: Named, shared: ReadonlySet<string>) =>
  `"${entry.label.replaceAll('"', "'")}"${shared.has(labelKey(entry.label)) ? ` [ref ${refOf(entry)}]` : ""}`;

/** Names the entries still in force that share an ended entry's label, so a notice never ends them. */
function survivors(entry: Named, inForce: ReadonlyArray<Named>, shared: ReadonlySet<string>) {
  const key = labelKey(entry.label);
  if (!shared.has(key)) return "";
  const kept = inForce.filter((other) => labelKey(other.label) === key);
  if (kept.length === 0) return "";
  const refs = kept.map((other) => `[ref ${refOf(other)}]`).join(", ");
  return kept.length === 1
    ? `; ${refs} under the same label is a different entry and still applies`
    : `; ${refs} under the same label are different entries and still apply`;
}

type Notices = {
  readonly inForce: ReadonlyArray<Named>;
  readonly shared: ReadonlySet<string>;
};

/**
 * Tells a conversation, once, which entries it was given have reached their end date. Labels
 * only: an ended entry's text never reaches the agent again.
 */
function renderRecordExpired(
  entries: ReadonlyArray<Named & Pick<ThreadRecordEntry, "until">>,
  { inForce, shared }: Notices,
): string {
  if (entries.length === 0) return "";
  const lines = entries.map((entry) =>
    escapeRecordData(
      `- ${quoted(entry, shared)} ended ${entry.until ?? ""}${survivors(entry, inForce, shared)}`,
    ),
  );
  return [
    "<weave_record_expired>",
    "These standing instructions or decisions you were given reached their end date and no longer apply; stop following them. When one would have changed your reply, say in one short sentence that it ended; do not mention one that would not.",
    ...lines,
    "</weave_record_expired>",
  ].join("\n");
}

/**
 * Tells a conversation, once, which entries it was given the user has since withdrawn, by the
 * label and end date it was given them under. Labels only, as for ended entries.
 */
function renderRecordWithdrawn(
  entries: ReadonlyArray<Named & Pick<ThreadRecordEntry, "until">>,
  { inForce, shared }: Notices,
): string {
  if (entries.length === 0) return "";
  const lines = entries.map((entry) =>
    escapeRecordData(
      `- ${quoted(entry, shared)}${entry.until === undefined ? "" : ` (until ${entry.until})`}${survivors(entry, inForce, shared)}`,
    ),
  );
  return [
    "<weave_record_withdrawn>",
    "The user or an agent withdrew these standing instructions, decisions or overrides you were given, named by label; stop following them, however you first saw them in this conversation. Any instruction or decision one of them made an exception to applies again; keep following those still given to you.",
    ...lines,
    "</weave_record_withdrawn>",
  ].join("\n");
}

const escapeRecordData = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/^(\s*User message):/gim, "$1&#58;");

function renderEntry(entry: ThreadRecordEntry, shared: ReadonlySet<string> = new Set()) {
  const label = entry.kind === "instruction" ? "Standing instruction" : "Decision in force";
  const ref = shared.has(labelKey(entry.label)) ? ` [ref ${refOf(entry)}]` : "";
  const until = entry.until === undefined ? "" : ` | Until ${entry.until}`;
  const byAgent = entry.overrideChange === undefined ? "" : " | Applied by an agent";
  const data = escapeRecordData(
    `${label}: ${entry.label}${ref}\nApplies to: ${entry.appliesTo}${until}${byAgent}\n${entry.text}`,
  );
  return `<weave_thread_record_entry>\n${data}\n</weave_thread_record_entry>`;
}

/** An override sent into a running turn, so the agent follows it before its next turn. */
export const renderOverrideSteer = (entry: ThreadRecordEntry) =>
  [
    "A temporary override that reaches this thread takes effect now, in this turn:",
    renderEntry(entry),
    "Change what you are doing to follow it, and keep working otherwise. It stays in your thread record until it ends. No reply is needed.",
  ].join("\n");

/** Estimate one entry before adding the record envelope and separators. */
export function estimateRecordEntryTokens(entry: ThreadRecordEntry) {
  return estimateTextTokens(renderEntry(entry));
}

const TEMPORARY_NOTE =
  "Temporary entries follow, each in force until its date and only where it applies. Where one conflicts with a standing entry or a decision in force, follow the temporary entry until it ends; the other applies again after. If the user has since explicitly corrected or withdrawn a temporary entry in this conversation, follow the user's latest word instead.";

/**
 * Entries with an end date are temporary exceptions. They read last, so a standing
 * entry never comes after an exception to it.
 */
const exceptionsLast = (entries: ReadonlyArray<ThreadRecordEntry>) => [
  ...entries.filter((entry) => entry.until === undefined),
  ...entries.filter((entry) => entry.until !== undefined),
];

/**
 * Render the confirmed entries, exceptions last, and measure the exact text the model gets.
 * `shared` holds the labels whose entries carry their ref, by default those two or more share.
 */
export function renderThreadRecord(
  confirmed: ReadonlyArray<ThreadRecordEntry>,
  shared: ReadonlySet<string> = sharedLabels(confirmed),
): Omit<ThreadRecordPreview, "budget"> {
  if (confirmed.length === 0)
    return { text: "", header: "", estimatedTokens: 0, headerTokens: 0, entries: [] };
  const entries = exceptionsLast(confirmed);
  const firstTemporary = entries.findIndex((entry) => entry.until !== undefined);
  let text = heading;
  const headingTokens = estimateTextTokens(heading);
  let estimatedTokens = headingTokens;
  const lines = entries.map((entry, index) => {
    const note = index === firstTemporary ? `${TEMPORARY_NOTE}\n` : "";
    const rendered = `${index === 0 ? "" : "\n"}${note}${renderEntry(entry, shared)}${index === entries.length - 1 ? closing : ""}`;
    text += rendered;
    const total = estimateTextTokens(text);
    const entryTokens = total - estimatedTokens;
    estimatedTokens = total;
    return { entry, text: rendered, estimatedTokens: entryTokens };
  });
  return {
    text,
    header: heading,
    estimatedTokens,
    headerTokens: headingTokens,
    entries: lines,
  };
}

/** The record's exceptions alone, restated after other guidance a prompt carries. */
export const renderRecordExceptions = (
  entries: ReadonlyArray<ThreadRecordEntry>,
  shared = sharedLabels(entries),
) =>
  renderThreadRecord(
    entries.filter((entry) => entry.until !== undefined),
    shared,
  ).text;

/** The record without its exceptions, for a prompt that carries them after its decisions. */
export const renderRecordStanding = (
  entries: ReadonlyArray<ThreadRecordEntry>,
  shared = sharedLabels(entries),
) =>
  renderThreadRecord(
    entries.filter((entry) => entry.until === undefined),
    shared,
  ).text;

/**
 * The record a prompt carries and the notices for entries the conversation was given that have
 * since ended or been withdrawn. Where an ended entry and another one share a label, both carry
 * their ref, and the notice names the entry still in force so it is never taken as ended too.
 */
export function renderRecordDelivery(input: {
  readonly inForce: ReadonlyArray<ThreadRecordEntry>;
  readonly ended: ReadonlyArray<ThreadRecordEntry>;
  readonly withdrawn: ReadonlyArray<ThreadRecordEntry>;
}) {
  const { inForce } = input;
  const shared = sharedLabels([...inForce, ...input.ended, ...input.withdrawn]);
  return {
    text: renderThreadRecord(inForce, shared).text,
    standing: renderRecordStanding(inForce, shared),
    exceptions: renderRecordExceptions(inForce, shared),
    ended: [
      renderRecordExpired(input.ended, { inForce, shared }),
      renderRecordWithdrawn(input.withdrawn, { inForce, shared }),
    ]
      .filter((part) => part !== "")
      .join("\n\n"),
  };
}

/**
 * The channel guidance, record and decisions a prompt carries, in delivery order. When decisions
 * follow the record, or guidance arrives without it, the record's exceptions come last so no
 * standing rule reads as overriding one; a record sent alongside then leaves them out, so they
 * reach the model once.
 */
export function orderStandingGuidance(parts: {
  readonly guidance: string;
  readonly record: { readonly text: string; readonly standing: string } | undefined;
  readonly decisions: string;
  readonly exceptions: string;
}): string {
  const record = parts.record?.text ?? "";
  const restate =
    parts.exceptions !== "" && (parts.decisions !== "" || (record === "" && parts.guidance !== ""));
  return [
    parts.guidance,
    restate ? (parts.record?.standing ?? "") : record,
    parts.decisions,
    restate ? parts.exceptions : "",
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

const CHECK_OPENING = "Weavewing added this after compaction; it is not from the user.";
const READ_RECORD =
  "If your summary keeps a standing instruction the user gave for this thread that no confirmed entry shown here holds, look it up before you act on it: call `thread_record_read` with `search` set to two or three consecutive words copied from its wording. A search returns matching entries in every state. Search at most twice, and never page through the whole record.";
const SKIPPED =
  "- Skip one-off requests, requirements for the feature at hand, instructions the user later withdrew, your own inferences, and rules from files or other agents.";
const PRIVATE_REPLY =
  "In your reply, never list the record's other proposals or describe this check.";

const compactionCheck = (proposals: number) =>
  [
    "<weave_record_check>",
    ...(proposals >= THREAD_RECORD_MAX_PROPOSALS
      ? [
          `${CHECK_OPENING} The record already holds its limit of ${proposals} unconfirmed proposals, so do not call \`thread_record_add\`, and retire, revise or shorten nothing.`,
          READ_RECORD,
          "- If a search finds the instruction in any state, confirmed, proposed, retired or expired, say nothing about it.",
          "- Otherwise, when the summary kept the user's exact words, name the instruction in your reply so the user can confirm it once the record has room.",
          SKIPPED,
          PRIVATE_REPLY,
        ]
      : [
          `${CHECK_OPENING} ${READ_RECORD}`,
          "- Propose it with `thread_record_add` only when the summary kept the user's exact words and your searches found it in no state: confirmed, proposed, retired or expired. Copy those words into text unchanged, leaving out other topics from the same message, and set source only to a message ID the summary kept. Never write a quote or an ID the summary does not hold.",
          "- When the summary kept only a paraphrase, propose nothing; ask the user in your reply to restate the instruction if they want it kept.",
          SKIPPED,
          "- If `thread_record_add` reports the record's limit, retire, revise and shorten nothing; name the instructions you could not add in your reply.",
          `${PRIVATE_REPLY} The user confirms each proposal, so never treat one as confirmed.`,
        ]),
    "</weave_record_check>",
  ].join("\n");

/**
 * The text that restores the record after the provider compacts. With `check`, it also asks the
 * agent to propose standing instructions its summary kept but the record lacks.
 */
export function renderCompactionRestore(
  entries: ReadonlyArray<ThreadRecordEntry>,
  check: boolean,
): string {
  const record = renderThreadRecord(entries.filter(({ state }) => state === "active")).text;
  if (!check) return record;
  const proposals = entries.filter(({ state }) => state === "proposed").length;
  return [record, compactionCheck(proposals)].filter((part) => part !== "").join("\n\n");
}

/**
 * The record text a prompt carries and the fingerprint to acknowledge, or undefined when none is
 * due. A conversation gets it again once changed, compacted or reset, with `ended` alongside.
 * One delivered before fingerprints held an unknown set, so it gets the record or a clear once.
 */
export function recordToSend(input: {
  readonly text: string;
  readonly standing: string;
  readonly fingerprint: string;
  readonly ended: string;
  readonly fresh: boolean;
  readonly covered: number | null;
  readonly latest: number;
  readonly delivered: string | null;
}): { readonly text: string; readonly standing: string; readonly fingerprint: string } | undefined {
  const { fingerprint } = input;
  const join = (parts: ReadonlyArray<string>) => parts.filter((part) => part !== "").join("\n\n");
  // `standing` is the same delivery with the record's exceptions left for later in the prompt.
  const sent = (withRecord: boolean, ...parts: ReadonlyArray<string>) => ({
    text: join([withRecord ? input.text : "", ...parts]),
    standing: join([withRecord ? input.standing : "", ...parts]),
    fingerprint,
  });
  if (input.fresh || (input.covered === null && input.delivered === null)) {
    return input.text === "" ? undefined : sent(true);
  }
  if (input.delivered === null) {
    return input.text === "" ? sent(false, THREAD_RECORD_NONE_IN_FORCE) : sent(true);
  }
  if (input.text === "") {
    return input.delivered === ""
      ? undefined
      : sent(false, input.ended, THREAD_RECORD_NONE_IN_FORCE);
  }
  const reset = input.covered === null || input.latest > input.covered;
  if (reset || input.delivered !== fingerprint) return sent(true, input.ended);
  return undefined;
}
