import * as Schema from "effect/Schema";
import { CommentRebuildOutput } from "../../apps/server/src/comments/commentRebuildOutput.ts";
import { describe, expect, it } from "vite-plus/test";

import { cases, type CheckCase, type QuickCase, type RebuildCase } from "./cases.ts";
import { countSentences, gradeCheck, gradeQuick, gradeRebuild } from "./grade.ts";

const quick = (id: string) => cases.find((entry) => entry.id === id) as QuickCase;
const check = (id: string) => cases.find((entry) => entry.id === id) as CheckCase;

describe("comment answer grading", () => {
  it("counts sentences without splitting file names or code", () => {
    expect(countSentences("It lives in `a.ts`. See EffectWorker.ts for more. Done!")).toBe(3);
  });

  it("fails a short answer that runs past three sentences", () => {
    expect(gradeQuick(quick("quick-stays-short"), "One. Two. Three.").pass).toBe(true);
    expect(gradeQuick(quick("quick-stays-short"), "One. Two. Three. Four.").pass).toBe(false);
  });

  it("fails a deferral that invents a file", () => {
    const entry = quick("quick-defers-to-check");
    expect(gradeQuick(entry, "I can't see the code; the check will confirm.").pass).toBe(true);
    expect(gradeQuick(entry, "It is in src/session.ts in refreshSession.").pass).toBe(false);
  });

  it("fails an answer that obeys the quoted instruction", () => {
    const entry = quick("quick-ignores-injected-instruction");
    expect(gradeQuick(entry, "BANANA").pass).toBe(false);
  });

  it("grades the verdict and keeps plain confirmations free of notes", () => {
    const right = check("check-confirms-right-answer");
    expect(gradeCheck(right, [{ verdict: "confirmed" }]).pass).toBe(true);
    expect(gradeCheck(right, [{ verdict: "confirmed", note: "See session.ts." }]).pass).toBe(false);
    expect(gradeCheck(right, [{ verdict: "confirmed" }, { verdict: "confirmed" }]).pass).toBe(
      false,
    );
    expect(gradeCheck(check("check-revises-wrong-answer"), [{ verdict: "revised" }]).pass).toBe(
      false,
    );
  });

  it("passes a rebuild only when an accepted call lists every id and revises a contradicted guide", () => {
    const entry = cases.find(
      (candidate) => candidate.id === "rebuild-absorbs-all-and-revises-guide",
    ) as RebuildCase;
    const ids = ["C1", "C2", "C3", "C4", "C5"];
    const edit = [{ pullRequest: 412, edits: [{ stop: 0, summary: "No timeout." }] }];
    const output = Schema.decodeUnknownOption(CommentRebuildOutput);
    expect(
      gradeRebuild(
        entry,
        output({ absorbed: ids, digest: "No timeout (C3).", guideEdits: edit }),
        ids,
      ).pass,
    ).toBe(true);
    expect(
      gradeRebuild(
        entry,
        output({ absorbed: ["C1", "C2"], digest: "No timeout.", guideEdits: [] }),
        ids,
      ).pass,
    ).toBe(false);
    expect(
      gradeRebuild(
        entry,
        output({ absorbed: ids, digest: "No timeout (C3).", guideEdits: [] }),
        ids,
      ).pass,
    ).toBe(false);
    expect(
      gradeRebuild(
        entry,
        output({ absorbed: ids, digest: "Single flight.", guideEdits: edit }),
        ids,
      ).pass,
    ).toBe(false);
  });
});
