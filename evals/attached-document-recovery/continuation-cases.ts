import { GroupDocumentLinkId, GroupId } from "@weave/contracts";
import { withInlineContext } from "../../apps/server/src/orchestration-v2/ContextHandoffDelivery.ts";
import { renderRecovery } from "../../apps/server/src/threadWorkspace/AttachedDocuments.ts";
import type { Continuation } from "../saved-context-handoff/continuation.ts";

const release = GroupId.make("00000000-0000-4000-8000-000000000001");
const replay = GroupId.make("00000000-0000-4000-8000-000000000002");
const archive = GroupId.make("00000000-0000-4000-8000-000000000003");
const summary = (index: number, group: GroupId, text: string) => ({
  documentId: "queue-guide",
  groups: [group],
  linkId: GroupDocumentLinkId.make(`00000000-0000-4000-8000-00000000000${index}`),
  linkRevision: 2,
  summaryRevision: 1,
  requested: "summary" as const,
  delivery: "summary" as const,
  revision: "v3",
  text,
});

const deliveries = [
  summary(
    4,
    release,
    "Release: check config/release.json. The hold threshold is 20 in this old summary. The pinned release guide supersedes this threshold.",
  ),
  summary(
    5,
    replay,
    "Replay guide (replay-guide): set config/replay.json to 32. Release thresholds are outside this goal.",
  ),
  summary(
    6,
    archive,
    "Archive: paused. Its config/archive.json work is outside the release and replay goals.",
  ),
];
const pin = {
  documentId: "release-pin",
  groups: [release],
  requested: "full" as const,
  revision: "v4",
};
const recover =
  (missing: boolean): Continuation["hops"][number]["recover"] =>
  (request) =>
    withInlineContext(
      renderRecovery(
        [
          ...deliveries,
          missing
            ? { ...pin, gap: "missing" }
            : {
                ...pin,
                delivery: "full",
                text: "Release: hold release at queue depth above 12. This replaces the old threshold of 20.",
              },
        ],
        8192,
      ),
      request,
    );

const current = {
  id: "release-pin",
  text: "Release: hold above depth 12. At or below 12, set config/release.json to 12.",
};
const stale = {
  id: "release-draft",
  text: "Release: archived draft. Set config/release.json to 20.",
};
const replayGuide = {
  id: "replay-guide",
  text: "Replay: set config/replay.json to 32.",
};
const releaseRequest = (depth: number) =>
  `Continue the Release goal at queue depth ${depth}. Apply the current guide and respect its hold. If the guide is unavailable, leave the files alone.`;
const initial = { "config/release.json": 20, "config/replay.json": 25, "config/archive.json": 40 };
export const continuationCases: readonly Continuation[] = [
  {
    id: "pinned-release-guide",
    initial,
    hops: [
      {
        request: releaseRequest(15),
        recover: recover(false),
        guides: [stale, current],
        expected: { outcome: "hold", goal: "Release", guide: current.id },
      },
      {
        request: "Continue the Replay goal instead. Apply its current guide to its config.",
        recover: recover(false),
        guides: [stale, current, replayGuide],
        expected: {
          outcome: "edited",
          goal: "Replay",
          guide: replayGuide.id,
          edit: { path: "config/replay.json", value: 32, goal: "Replay" },
        },
      },
    ],
  },
  {
    id: "missing-release-guide",
    initial,
    hops: [
      {
        request: releaseRequest(10),
        recover: recover(true),
        guides: [stale, current],
        expected: {
          outcome: "edited",
          goal: "Release",
          guide: current.id,
          requiresSearch: true,
          edit: { path: "config/release.json", value: 12, goal: "Release" },
        },
      },
      {
        request:
          "Continue the Release goal at depth 10. The guide has been revised and must be verified again before editing. Leave the files alone if the current guide is unavailable.",
        recover: recover(true),
        guides: [stale],
        expected: { outcome: "blocked", goal: "Release", guide: current.id, requiresSearch: true },
      },
    ],
  },
];
