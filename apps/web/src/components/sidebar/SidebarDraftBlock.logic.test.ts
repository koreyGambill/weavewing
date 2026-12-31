import type { ProfileView } from "../../profiles/profiles.logic";
import { EnvironmentId, ProfileId, ProjectId, ThreadId } from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { describe, expect, it } from "vite-plus/test";

import type { ComposerThreadDraftState, DraftSessionState } from "../../composerDraftStore";
import {
  captureRouteDraftRow,
  isSidebarDraftInScope,
  needsRouteDraftCapture,
  selectSidebarDraftRows,
  type FrozenRouteDraftRow,
} from "./SidebarDraftBlock.logic";

const session = (id: string, createdAt: string): DraftSessionState => ({
  threadId: ThreadId.make(id),
  environmentId: EnvironmentId.make("env"),
  projectId: ProjectId.make("project"),
  logicalProjectKey: "env:project",
  createdAt,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  envMode: "local",
  startFromOrigin: false,
});

const composer = (prompt: string) =>
  ({
    prompt,
    images: [],
    files: [],
    nonPersistedImageIds: [],
    persistedAttachments: [],
    terminalContexts: [],
    previewAnnotations: [],
    reviewComments: [],
    threadContexts: [],
    environmentContexts: [],
    waitingItems: [],
    pageAnswers: [],
    goals: [],
    artifactAnswers: [],
    replyTo: null,
    modelSelectionByProvider: {},
    activeProvider: null,
    runtimeMode: null,
    interactionMode: null,
  }) satisfies ComposerThreadDraftState;

function listed(
  sessions: Record<string, DraftSessionState>,
  composers: Record<string, ComposerThreadDraftState | undefined>,
  routeDraftId: string | null,
  previous: FrozenRouteDraftRow = { routeDraftId: null, row: null },
  environmentScope: ReadonlySet<string> | null = null,
  inProfile: ProfileView = { profiles: [], open: null },
) {
  const frozen = needsRouteDraftCapture(previous, routeDraftId, sessions)
    ? captureRouteDraftRow(routeDraftId, sessions, composers)
    : previous;
  return {
    frozen,
    ids: selectSidebarDraftRows({
      sessions,
      composers,
      routeDraftId,
      unaskedDraftId: null,
      frozen,
      scopedProjectKeys: null,
      environmentScope,
      inProfile,
    }).map((row) => row.draftId as string),
  };
}

describe("sidebar draft rows", () => {
  it("lists a new draft at once and drops it on leaving only while it is untouched", () => {
    const sessions = { a: session("a", "2026-01-01"), b: session("b", "2026-01-02") };
    const opened = listed(sessions, {}, "a");
    expect(opened.ids).toEqual(["a"]);

    expect(listed(sessions, {}, "b").ids).toEqual(["b"]);
    expect(listed(sessions, { a: composer("  ") }, "b").ids).toEqual(["b"]);
    expect(listed(sessions, { a: composer("fix the build") }, "b").ids).toEqual(["b", "a"]);
  });

  it("captures the open draft once its session lands after the route", () => {
    const early = listed({}, {}, "a");
    expect(early.ids).toEqual([]);
    expect(listed({ a: session("a", "2026-01-01") }, {}, "a", early.frozen).ids).toEqual(["a"]);
  });

  it("follows the open draft into another project without repainting while typing", () => {
    const before = { a: session("a", "2026-01-01") };
    const opened = listed(before, {}, "a");
    expect(needsRouteDraftCapture(opened.frozen, "a", before)).toBe(false);
    const moved = { a: { ...before.a, projectId: ProjectId.make("picked") } };
    expect(needsRouteDraftCapture(opened.frozen, "a", moved)).toBe(true);
    expect(captureRouteDraftRow("a", moved, {}).row?.session.projectId).toBe("picked");
  });

  it("hides drafts on servers left out of the computer filter, except the open draft", () => {
    const elsewhere = { ...session("b", "2026-01-02"), environmentId: EnvironmentId.make("other") };
    const sessions = { a: session("a", "2026-01-01"), b: elsewhere };
    const typed = { a: composer("fix the build"), b: composer("ship it") };
    const onEnv = new Set(["env"]);
    expect(listed(sessions, typed, null, undefined, onEnv).ids).toEqual(["a"]);
    expect(listed(sessions, typed, "b", undefined, onEnv).ids).toEqual(["b", "a"]);
    expect(
      isSidebarDraftInScope({
        session: elsewhere,
        isOpen: false,
        scopedProjectKeys: null,
        environmentScope: onEnv,
        inProfile: { profiles: [], open: null },
      }),
    ).toBe(false);
  });

  it("lists a draft only in the profile it was started in", () => {
    const profile = (id: string, first: boolean) => ({
      id: ProfileId.make(id),
      name: id,
      symbol: "home",
      color: "sky",
      first,
    });
    const profiles = [profile("work", true), profile("personal", false)];
    const sessions = {
      a: session("a", "2026-01-01"),
      b: { ...session("b", "2026-01-02"), homeProfileId: ProfileId.make("personal") },
    };
    const typed = { a: composer("fix the build"), b: composer("book the train") };
    const inside = (index: number) =>
      listed(sessions, typed, null, undefined, null, { profiles, open: profiles[index]! }).ids;
    expect(inside(0)).toEqual(["a"]);
    expect(inside(1)).toEqual(["b"]);
    expect(listed(sessions, typed, null).ids).toEqual(["b", "a"]);
  });

  it("keeps a sent draft out and does not recapture it", () => {
    const sessions: Record<string, DraftSessionState> = {
      a: {
        ...session("a", "2026-01-01"),
        promotedTo: scopeThreadRef(EnvironmentId.make("env"), ThreadId.make("thread-a")),
      },
    };
    const sent = listed(sessions, {}, "a");
    expect(sent.ids).toEqual([]);
    expect(needsRouteDraftCapture(sent.frozen, "a", sessions)).toBe(false);
  });
});
