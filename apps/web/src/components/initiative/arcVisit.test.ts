import { EnvironmentId, GroupId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { beginArcVisit, newsSince, nextArcVisit, rememberArcVisit } from "./arcVisit";

const MINUTE = 60_000;
const at = 1_000_000 * MINUTE;

it("counts from the newest thing seen, from a day ago at first, and keeps the news for a quick return", () => {
  const first = nextArcVisit(null, at);
  expect(newsSince(first)).toBe(at - 24 * 60 * MINUTE);
  const seen = { ...first, until: at - 5 * MINUTE };
  expect(nextArcVisit(seen, at + 10 * MINUTE).since).toBeNull();
  const later = nextArcVisit(seen, at + 100 * MINUTE);
  expect(newsSince(later)).toBe(at - 5 * MINUTE);
  expect(newsSince(nextArcVisit(later, at + 120 * MINUTE))).toBe(at - 5 * MINUTE);
});

it("never moves back what another window has seen", () => {
  const environmentId = EnvironmentId.make("environment");
  const arcId = GroupId.make("00000000-0000-4000-8000-0000000000fe");
  rememberArcVisit(environmentId, arcId, { since: at, until: at + 9, seenAt: at });
  rememberArcVisit(environmentId, arcId, { since: null, until: at + 3, seenAt: at + MINUTE });
  expect(beginArcVisit(environmentId, arcId, at + 100 * MINUTE).since).toBe(at + 9);
});
