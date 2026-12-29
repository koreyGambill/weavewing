import { DEFAULT_MODEL, ProviderInstanceId, type ModelSelection } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";
import { resolveNewThreadModelSelectionOverride, threadAgentIsUnchosen } from "./chatThreadActions";

const PROJECT_DEFAULT_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "project-default",
};
const CARRIED_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "carried-model",
};

describe("chatThreadActions", () => {
  it("does not carry a non-explicit model from the destination draft back into itself", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-a",
      }),
    ).toBeNull();
  });

  it("takes only the server's own untouched first thread for one nobody chose an agent for", () => {
    type Thread = Parameters<typeof threadAgentIsUnchosen>[0];
    const opened = {
      latestRun: null,
      itemCount: 0,
      runtime: null,
      source: { createdBy: "system", creationSource: "server" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL },
    } as Thread;
    expect(threadAgentIsUnchosen(opened)).toBe(true);
    expect(threadAgentIsUnchosen({ ...opened, itemCount: 1 })).toBe(false);
    expect(threadAgentIsUnchosen({ ...opened, modelSelection: CARRIED_SELECTION })).toBe(false);
    expect(
      threadAgentIsUnchosen({
        ...opened,
        source: { createdBy: "user", creationSource: "web" },
      } as Thread),
    ).toBe(false);
  });

  it("keeps the project default above any carried selection", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: PROJECT_DEFAULT_SELECTION,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-b",
      }),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
  });
});
