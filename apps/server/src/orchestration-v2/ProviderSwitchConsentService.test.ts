import { describe, expect, it } from "@effect/vitest";
import { TurnItemId } from "@weave/contracts";

import { AttachmentClaimError } from "./AttachmentClaims.ts";
import { ProviderSwitchConsentStaleError } from "./ProviderSwitchConsent.ts";
import { switchError, switchPreview } from "./ProviderSwitchConsentService.ts";

const proposal = {
  route: "inline" as const,
  carriedItemIds: [TurnItemId.make("item-1"), TurnItemId.make("item-2")],
  carry: { mode: "whole" as const, coveredItems: 5, omittedItems: 3, omittedToolItems: 2 },
  historyBudgetTokens: 12_000,
  inlineLimitApplied: false,
  coverage: {
    carriedMessages: 2,
    carriedToolItems: 0,
    omittedMessages: 1,
    omittedToolItems: 2,
    unavailableItems: 0,
  },
};

describe("provider switch consent service", () => {
  it("shows coverage and sizing without sending carried item IDs to the client", () => {
    const sizing = {
      windowTokens: 128_000,
      windowSource: "default" as const,
      reserveTokens: 32_000,
      nativeTokens: 0,
      turnTokens: 40,
      budgetTokens: 95_960,
    };
    const preview = switchPreview("plan-a", proposal, {
      sizing,
      provisional: ["model_window"],
    });
    expect(preview).toEqual({
      planId: "plan-a",
      route: "inline",
      carry: proposal.carry,
      historyBudgetTokens: 12_000,
      inlineLimitApplied: false,
      coverage: proposal.coverage,
      sizing,
      provisional: ["model_window"],
    });
    expect(JSON.stringify(preview)).not.toContain("item-1");
  });

  it("leaves sizing unstated on a revision instead of claiming nothing is provisional", () => {
    const revised = switchPreview("plan-b", proposal);
    expect(revised).not.toHaveProperty("sizing");
    expect(revised).not.toHaveProperty("provisional");
  });

  it("tells the client whether to preview again, attach again or retry", () => {
    expect(switchError(new ProviderSwitchConsentStaleError({ reason: "draft" }))).toMatchObject({
      reason: "stale",
      staleReason: "draft",
    });
    expect(
      switchError(new AttachmentClaimError({ message: "Attachment 'a.png' cannot be sent." })),
    ).toMatchObject({ reason: "attachment", detail: "Attachment 'a.png' cannot be sent." });
    expect(switchError(new Error("The thread was deleted."))).toMatchObject({
      reason: "failed",
      detail: "The thread was deleted.",
    });
  });
});
