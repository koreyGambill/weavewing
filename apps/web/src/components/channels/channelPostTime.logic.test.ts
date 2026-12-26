import { expect, it } from "vite-plus/test";

import { channelPostTime } from "./channelPostTime";

it("names the date of what happened to a post on another day than it was posted", () => {
  const postedAt = "2026-12-08T23:50:00.000Z";
  expect(channelPostTime("2026-12-08T23:59:00.000Z", true, postedAt)).toBe("23:59");
  expect(channelPostTime("2026-12-09T00:01:00.000Z", true, postedAt)).toBe("9 Dec 00:01");
});
