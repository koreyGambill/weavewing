import { expect, it } from "vite-plus/test";

import { retryAttemptLabel } from "./connectionTone";

it("counts retries only while the connection still retries", () => {
  expect(retryAttemptLabel({ phase: "backoff", attempt: 6 })).toBe("Retrying · attempt 6");
  expect(retryAttemptLabel({ phase: "connecting", attempt: 2 })).toBe("Retrying · attempt 2");
  expect(retryAttemptLabel({ phase: "connecting", attempt: 0 })).toBeNull();
  expect(retryAttemptLabel({ phase: "blocked", attempt: 1 })).toBeNull();
});
