import { EnvironmentId, ProviderDriverKind, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  conversationOnlyReason,
  handoffResultSummary,
  linkContextCarryNote,
  linkConversationOnlyReason,
} from "./threadTransfer.ts";

const result = {
  environmentId: EnvironmentId.make("box"),
  threadId: ThreadId.make("thread"),
  environmentLabel: "Box",
};

describe("conversationOnlyReason", () => {
  it("reads the reason only from a refusal that carries one", () => {
    expect(conversationOnlyReason({ conversationOnly: "Box runs an older version." })).toBe(
      "Box runs an older version.",
    );
    expect(conversationOnlyReason(new Error("The thread is busy."))).toBeNull();
    expect(conversationOnlyReason(undefined)).toBeNull();
  });
});

describe("linkConversationOnlyReason", () => {
  it("says conversation only when the source cannot send files, whatever the link", () => {
    const fullAccess = { access: "full-access", label: "Box" } as const;
    expect(linkConversationOnlyReason(fullAccess, { carriesFiles: true })).toBeNull();
    expect(linkConversationOnlyReason(fullAccess, { carriesFiles: false })).toBe(
      "This machine runs a version that cannot send a thread's files.",
    );
    expect(
      linkConversationOnlyReason({ access: "auto", label: "Box" }, { carriesFiles: true }),
    ).toContain("full access");
  });
});

describe("linkContextCarryNote", () => {
  it("notes destination degradation for mixed-version peers before confirmation", () => {
    expect(linkContextCarryNote({ label: "Box" }, { mode: "summary" })).toBeNull();
    expect(
      linkContextCarryNote(
        {
          label: "Box",
          capabilities: { contextCarryMoves: true, contextCarrySummary: true } as never,
        },
        { mode: "summary" },
      ),
    ).toBeNull();
    expect(
      linkContextCarryNote({ label: "Box", capabilities: {} as never }, { mode: "whole" }),
    ).toBeNull();
    expect(
      linkContextCarryNote(
        { label: "Box", capabilities: {} as never },
        { mode: "recent", tokens: 64_000 },
      ),
    ).toContain("older version");
    expect(
      linkContextCarryNote(
        {
          label: "Box",
          capabilities: { contextCarryMoves: true } as never,
        },
        { mode: "summary" },
      ),
    ).toContain("whole saved conversation as text");
  });
});

describe("handoffResultSummary", () => {
  it("says what moved and why the source stayed open", () => {
    expect(
      handoffResultSummary(
        {
          ...result,
          sourceArchived: true,
          workspace: { branch: "feature", worktreePath: "/envs/1/repo" },
          evidence: { merged: 3, skipped: ["weavewing/pc/README.md"], filtered: [] },
          scratch: { merged: 2, skipped: [], filtered: [] },
        },
        "Box",
      ),
    ).toBe(
      "The conversation and branch feature are on Box. 3 evidence files copied, 1 kept as Box had them. 2 scratch files copied. The source thread is archived.",
    );
    expect(
      handoffResultSummary(
        {
          ...result,
          sourceArchived: false,
          workspace: { branch: "feature", worktreePath: null, problem: "Xwing failed." },
          notice: "Box has the conversation, but could not check out the files.",
        },
        "Box",
      ),
    ).toBe(
      "The conversation is on Box, without a checkout. The source thread is still open. Box has the conversation, but could not check out the files.",
    );
  });

  it("says whether the provider session moved with it", () => {
    const moved = {
      ...result,
      sourceArchived: true,
      workspace: { branch: "feature", worktreePath: "/envs/1/repo" },
    };
    expect(
      handoffResultSummary(
        { ...moved, nativeSession: { driver: ProviderDriverKind.make("codex") } },
        "Box",
      ),
    ).toBe(
      "The conversation and branch feature are on Box. Its next turn resumes the provider session there. The source thread is archived.",
    );
    expect(handoffResultSummary({ ...moved, nativeSession: null }, "Box")).toBe(
      "The conversation and branch feature are on Box. The provider session stayed here, so the thread continues from the conversation. The source thread is archived.",
    );
  });
});
