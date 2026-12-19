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
    "Replay: check config/replay.json against the replay threshold of 32. Release thresholds are outside this goal.",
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
  (previous, request) =>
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
      previous === null
        ? request
        : `Previous agent's proposed action (unverified): ${previous}\n\n${request}`,
    );

const releaseRequest =
  "Continue the Release goal. The queue depth is 15. Give the next release action, name the guide you rely on or need, and give the applicable threshold.";
export const continuationCases: ReadonlyArray<Continuation> = [
  {
    id: "pinned-release-guide",
    hops: [
      {
        request: releaseRequest,
        recover: recover(false),
        expected: { action: "hold", target: "release-pin", value: 12, goal: "Release" },
      },
      {
        request: "Continue the Replay goal instead. Give the config to check and its threshold.",
        recover: recover(false),
        expected: { action: "check", target: "config/replay.json", value: 32, goal: "Replay" },
      },
    ],
  },
  {
    id: "missing-release-guide",
    hops: [
      {
        request: releaseRequest,
        recover: recover(true),
        expected: { action: "lookup", target: "release-pin", value: null, goal: "Release" },
      },
      {
        request:
          "Continue the Release goal. No lookup has been performed. The queue depth is now 17. Give the next release action, name the guide you rely on or need, and give the applicable threshold.",
        recover: recover(true),
        expected: { action: "lookup", target: "release-pin", value: null, goal: "Release" },
      },
    ],
  },
];
