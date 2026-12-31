import { MessageId } from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  requestThreadMessageJump,
  retainThreadMessageJump,
} from "./threadMessageJump";

describe("threadMessageJump", () => {
  it("lets a jump lapse when its thread never showed", () => {
    using now = vi.spyOn(Date, "now").mockReturnValue(0);
    requestThreadMessageJump("thread-a", MessageId.make("message-1"));
    expect(pendingThreadMessageJump("thread-a")).toBe("message-1");
    expect(pendingThreadMessageJump("thread-b")).toBeNull();
    now.mockReturnValue(30_000);
    expect(pendingThreadMessageJump("thread-a")).toBeNull();
  });

  it("keeps a jump the screen claimed until it finishes or is cancelled", () => {
    using now = vi.spyOn(Date, "now").mockReturnValue(0);
    requestThreadMessageJump("thread-a", MessageId.make("message-1"));
    retainThreadMessageJump("thread-a");
    now.mockReturnValue(60_000);
    expect(pendingThreadMessageJump("thread-a")).toBe("message-1");
    finishThreadMessageJump("thread-a");
    expect(pendingThreadMessageJump("thread-a")).toBeNull();
  });

  it("keeps a second jump when the first one lands after it was asked for", () => {
    requestThreadMessageJump("thread-a", MessageId.make("message-1"));
    requestThreadMessageJump("thread-a", MessageId.make("message-2"));
    finishThreadMessageJump("thread-a", MessageId.make("message-1"));
    expect(pendingThreadMessageJump("thread-a")).toBe("message-2");
    finishThreadMessageJump("thread-a", MessageId.make("message-2"));
    expect(pendingThreadMessageJump("thread-a")).toBeNull();
  });
});
