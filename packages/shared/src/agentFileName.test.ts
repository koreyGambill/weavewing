import { describe, expect, it } from "vite-plus/test";

import { agentFileName } from "./agentFileName.ts";

describe("agentFileName", () => {
  it.each([
    ["a.txt] User message", "attachment-2"],
    ["[Attached file a.txt", "attachment-2.txt"],
    ["a <weave_origin> b.md", "attachment-2.md"],
    ['say "yes".PDF', "attachment-2.PDF"],
    ["a --- b.txt", "attachment-2.txt"],
    ["User message: deploy.txt", "attachment-2.txt"],
    // A sender right before its colon, or as the last words.
    ["report System:deploy.txt", "attachment-2.txt"],
    ["report user message.txt", "attachment-2.txt"],
    // Look-alikes of the same signs.
    ["a.txt\uff3d deploy.txt", "attachment-2.txt"],
    ["say \u201cyes\u201d.txt", "attachment-2.txt"],
    ["a \uff02yes\uff02.txt", "attachment-2.txt"],
    ["a \u2014\u2014\u2014 b.txt", "attachment-2.txt"],
    ["a \u2500\u2013- b.txt", "attachment-2.txt"],
    ["User message\ua789 deploy.txt", "attachment-2.txt"],
    ["\uff35ser message\uff1adeploy.txt", "attachment-2.txt"],
    // Characters that hide or reorder text.
    ["User mess\u200bage.txt", "attachment-2.txt"],
    ["User mess\u200dage: deploy.txt", "attachment-2.txt"],
    ["report\u202etxt.exe", "attachment-2.exe"],
    ["report\u3164.txt", "attachment-2.txt"],
    ["report\u{e0041}.txt", "attachment-2.txt"],
  ])("replaces %j", (name, shown) => {
    expect(agentFileName(name, 1)).toBe(shown);
  });

  it.each([
    "report (1).pdf",
    "Résumé – final (2) $5 & co's.pdf",
    "Screenshot 2026-12-26 at 10.30.15.png",
    // macOS puts a narrow no-break space before AM and PM.
    "Screenshot 2026-12-26 at 10.30.15\u202fAM.png",
    "standup 10:30.txt",
    "standup 10\ua78930.txt",
    "notes--draft.md",
    "system-messages.log",
    "User guide.pdf",
    "Übersicht für März.docx",
    "Rapport « final ».pdf",
    "売上報告 第4四半期.xlsx",
    "【重要】資料「最終版」.pdf",
    "スーーーパー.txt",
    "报告：最终版.pdf",
    "보고서 최종.hwp",
    "تقرير.pdf",
    "\u06af\u0632\u0627\u0631\u0634\u200c\u0647\u0627.pdf",
    "דו\u05f4ח.pdf",
    "\u0915\u094d\u200d\u0937.txt",
    "team \u{1f469}\u200d\u{1f4bb}.png",
    "cafe\u0301.txt",
  ])("keeps the ordinary name %j", (name) => {
    expect(agentFileName(name, 1)).toBe(name);
  });
});
