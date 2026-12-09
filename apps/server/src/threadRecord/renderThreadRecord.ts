import { type ThreadRecordEntry, type ThreadRecordPreview } from "@weave/contracts";
import { estimateTextTokens } from "@weave/provider-core/server/handoffBudget";

const heading = "Weavewing thread record\n\n";

/** Render the confirmed entries in order and measure the exact text that travels to the model. */
export function renderThreadRecord(entries: ReadonlyArray<ThreadRecordEntry>): ThreadRecordPreview {
  let text = "";
  let estimatedTokens = 0;
  const lines = entries.map((entry, index) => {
    if (index === 0) {
      text = heading;
      estimatedTokens = estimateTextTokens(heading);
    }
    const label = entry.kind === "instruction" ? "Standing instruction" : "Decision in force";
    const until = entry.until === undefined ? "" : ` | Until ${entry.until}`;
    const rendered = `${index === 0 ? "" : "\n\n"}${label}: ${entry.label}\nApplies to: ${entry.appliesTo}${until}\n${entry.text}`;
    text += rendered;
    const total = estimateTextTokens(text);
    const entryTokens = total - estimatedTokens;
    estimatedTokens = total;
    return { entry, text: rendered, estimatedTokens: entryTokens };
  });
  return {
    text,
    estimatedTokens,
    headerTokens: entries.length === 0 ? 0 : estimateTextTokens(heading),
    entries: lines,
  };
}
