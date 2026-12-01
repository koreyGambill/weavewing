import { ComposerContextId, type ComposerContextRecord } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import { sentContextOverview } from "./sentContextOverview";

const terminal: ComposerContextRecord = {
  version: 1,
  kind: "terminal",
  contextId: ComposerContextId.make("terminal_t1"),
  label: "Terminal 1 lines 3-4",
  terminalId: "t1",
  terminalLabel: "Terminal 1",
  lineStart: 3,
  lineEnd: 4,
  text: "build ok\ntests ok",
};
const mention: ComposerContextRecord = {
  version: 1,
  kind: "mention",
  contextId: ComposerContextId.make("mention_m"),
  label: "a.ts",
  path: "src/a.ts",
};

describe("sentContextOverview", () => {
  it("lists each carried reference once and opens it from the message's records", () => {
    const text = [terminal, mention, terminal]
      .map((record) => formatComposerContextReference(record))
      .join(" ");
    const overview = sentContextOverview({ text, context: { records: [mention, terminal] } }, true);

    expect(overview?.entries.map((entry) => entry.contextId)).toEqual(["terminal_t1"]);
    expect(overview?.records).toEqual([mention, terminal]);
  });

  it("only lists context after the message is acknowledged", () => {
    const message = {
      text: formatComposerContextReference(terminal),
      context: { records: [terminal] },
    };

    expect(sentContextOverview(message, false)).toBeNull();
    expect(sentContextOverview(message, true)?.entries).toHaveLength(1);
  });

  it("upgrades a message sent before structured context into entries with their records", () => {
    const overview = sentContextOverview(
      {
        text: "Why?\n<terminal_context>\n- Build line 7:\n  exit 1\n</terminal_context>",
      },
      true,
    );

    expect(overview?.entries).toHaveLength(1);
    expect(overview?.entries[0]?.sections.map((section) => section.text)).toEqual(["7 | exit 1"]);
    expect(overview?.records.map((record) => record.contextId)).toEqual([
      overview?.entries[0]?.contextId,
    ]);
  });

  it("has no entries when references carry nothing beyond their chip", () => {
    const text = formatComposerContextReference(mention);
    expect(sentContextOverview({ text, context: { records: [mention] } }, true)?.entries).toEqual(
      [],
    );
  });
});
