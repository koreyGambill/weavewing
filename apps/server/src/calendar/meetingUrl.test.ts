import { describe, expect, it } from "@effect/vitest";

import { findMeetingUrl } from "./meetingUrl.ts";

describe("findMeetingUrl", () => {
  it.each([
    ["https://meet.google.com/abc-defg-hij", "https://meet.google.com/abc-defg-hij"],
    [
      "Dial in: https://us02web.zoom.us/u/kd1 or join (https://us02web.zoom.us/j/123?pwd=a.1).",
      "https://us02web.zoom.us/j/123?pwd=a.1",
    ],
    [
      '<a href="https://teams.microsoft.com/l/meetup-join/19%3ameeting?a=1&amp;b=2">Join</a>',
      "https://teams.microsoft.com/l/meetup-join/19%3ameeting?a=1&b=2",
    ],
    ["Help: https://help.webex.com/en-us/article/meet", undefined],
    ["https://acme.webex.com/acme/j.php?MTID=m1", "https://acme.webex.com/acme/j.php?MTID=m1"],
    ["Options: https://teams.microsoft.com/meetingOptions/?organizerId=1", undefined],
    ["https://zoom.us/download", undefined],
    ["Room Lighthouse", undefined],
    ["https://storefront.example.com/j/123", undefined],
    ["https://zoom.us.example.com/j/123", undefined],
    ["https://evilzoom.us/j/123", undefined],
    ["https://zoom.us@example.com/j/123", undefined],
    ["https://meet.google.com@example.com/abc-defg-hij", undefined],
    ["https://user:secret@zoom.us/j/123", undefined],
    ["https://zoom.us:8443/j/123", undefined],
    ["zoommtg://zoom.us/j/123 javascript:alert(1)//zoom.us/j/123", undefined],
  ])("reads %s", (text, url) => {
    expect(findMeetingUrl([text])).toBe(url);
  });

  it("prefers the earlier text", () => {
    const [first, second] = ["https://whereby.com/standup", "https://zoom.us/j/123"];
    expect(findMeetingUrl(["", first, second])).toBe(first);
  });
});
