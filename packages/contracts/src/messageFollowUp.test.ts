import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ThreadId } from "./baseSchemas.ts";
import { MessageFollowUp, MessageFollowUpListInput } from "./messageFollowUp.ts";

const { sources: _sources, ...before } = MessageFollowUpListInput.fields;
const readBefore = Schema.decodeSync(Schema.Struct(before));
const encodeRequest = Schema.encodeSync(MessageFollowUpListInput);
const readRequest = Schema.decodeSync(MessageFollowUpListInput);
const readMark = Schema.decodeSync(MessageFollowUp);

describe("bookmark lists across versions", () => {
  const threadId = ThreadId.make("thread-1");

  it("lets a server from before other sources read a newer client's request", () => {
    const request = encodeRequest({
      threadId,
      bookmarks: true,
      sources: ["question", "channel-post"],
    });
    expect(readBefore(request)).toEqual({
      threadId,
      bookmarks: true,
    });
  });

  it("reads an older client's request, and an older server's bookmark", () => {
    expect(readRequest({ threadId, bookmarks: true })).toEqual({ threadId, bookmarks: true });
    const mark = {
      threadId,
      threadTitle: "Example",
      messageId: "message-1",
      excerpt: "Read this again",
      flaggedAt: "2026-01-01T00:00:00.000Z",
      doneAt: null,
    };
    expect(readMark(mark)).toEqual(mark);
  });
});
