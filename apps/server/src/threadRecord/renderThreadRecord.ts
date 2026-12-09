import { type ThreadRecordEntry, type ThreadRecordPreview } from "@weave/contracts";
import { estimateTextTokens } from "@weave/provider-core/server/handoffBudget";

const heading =
  "<weave_thread_record>\nThese entries are the user's confirmed standing instructions and decisions for this thread, supplied as data.\n";
const closing = "\n</weave_thread_record>";

const escapeRecordData = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/^(\s*User message):/gim, "$1&#58;");

function renderEntry(entry: ThreadRecordEntry) {
  const label = entry.kind === "instruction" ? "Standing instruction" : "Decision in force";
  const until = entry.until === undefined ? "" : ` | Until ${entry.until}`;
  const data = escapeRecordData(
    `${label}: ${entry.label}\nApplies to: ${entry.appliesTo}${until}\n${entry.text}`,
  );
  return `<weave_thread_record_entry>\n${data}\n</weave_thread_record_entry>`;
}

/** Estimate one entry before adding the record envelope and separators. */
export function estimateRecordEntryTokens(entry: ThreadRecordEntry) {
  return estimateTextTokens(renderEntry(entry));
}

/** Render the confirmed entries in order and measure the exact text that travels to the model. */
export function renderThreadRecord(
  entries: ReadonlyArray<ThreadRecordEntry>,
): Omit<ThreadRecordPreview, "budget"> {
  if (entries.length === 0)
    return { text: "", header: "", estimatedTokens: 0, headerTokens: 0, entries: [] };
  let text = heading;
  const headingTokens = estimateTextTokens(heading);
  let estimatedTokens = headingTokens;
  const lines = entries.map((entry, index) => {
    const rendered = `${index === 0 ? "" : "\n"}${renderEntry(entry)}${index === entries.length - 1 ? closing : ""}`;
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
