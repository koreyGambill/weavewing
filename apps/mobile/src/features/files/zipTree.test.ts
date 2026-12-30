import { expect, it } from "vite-plus/test";

import { zipDownloadTimeLeft } from "./zipTree";

it("counts one second and one minute left in the singular", () => {
  const left = (seconds: number) =>
    zipDownloadTimeLeft({
      receivedBytes: 1_000,
      totalBytes: 1_000 + seconds * 1_000,
      elapsedMs: 1_000,
    });
  expect(left(1)).toBe("About 1 second left");
  expect(left(59)).toBe("About 59 seconds left");
  expect(left(60)).toBe("About 1 minute left");
  expect(left(61)).toBe("About 2 minutes left");
});
