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

/** Render the confirmed entries in order and measure the exact text that travels to the model. */
export function renderThreadRecord(entries: ReadonlyArray<ThreadRecordEntry>): ThreadRecordPreview {
  if (entries.length === 0) return { text: "", estimatedTokens: 0, headerTokens: 0, entries: [] };
  let text = heading;
  const headingTokens = estimateTextTokens(heading);
  let estimatedTokens = headingTokens;
  const lines = entries.map((entry, index) => {
    const label = entry.kind === "instruction" ? "Standing instruction" : "Decision in force";
    const until = entry.until === undefined ? "" : ` | Until ${entry.until}`;
    const data = escapeRecordData(
      `${label}: ${entry.label}\nApplies to: ${entry.appliesTo}${until}\n${entry.text}`,
    );
    const rendered = `${index === 0 ? "" : "\n"}<weave_thread_record_entry>\n${data}\n</weave_thread_record_entry>`;
    text += rendered;
    const total = estimateTextTokens(text);
    const entryTokens = total - estimatedTokens;
    estimatedTokens = total;
    return { entry, text: rendered, estimatedTokens: entryTokens };
  });
  text += closing;
  const total = estimateTextTokens(text);
  return {
    text,
    estimatedTokens: total,
    headerTokens: headingTokens + total - estimatedTokens,
    entries: lines,
  };
}
