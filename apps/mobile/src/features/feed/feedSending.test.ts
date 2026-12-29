import { AsyncResult } from "effect/reactivity";
import { ChannelError } from "@weave/contracts";
import { Cause } from "effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";

type Draft = {
  text: string;
  feedRequest?: { id: string; texts: readonly string[]; remembered?: boolean };
};
const phone = vi.hoisted(() => ({
  drafts: new Map<string, Draft>(),
  /** What a restarted app would read. */
  stored: "",
  ids: 0,
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => `request-${(phone.ids += 1)}` }));
vi.mock("../../state/use-composer-drafts", () => {
  const read = (key: string) => phone.drafts.get(key) ?? { text: "" };
  return {
    getComposerDraftSnapshot: read,
    setComposerDraftText: (key: string, text: string) =>
      phone.drafts.set(key, { ...read(key), text }),
    setComposerDraftFeedRequest: (key: string, request: Draft["feedRequest"] | null) => {
      const { feedRequest: _previous, ...draft } = read(key);
      phone.drafts.set(key, request === null ? draft : { ...draft, feedRequest: request });
    },
    flushComposerDrafts: async () => {
      phone.stored = JSON.stringify([...phone.drafts]);
    },
    useComposerDraft: vi.fn(),
  };
});

import { feedPostDeleted, feedSending, sendFeedDrafts, typeFeedDraft } from "./feedSending";

let key = "";
let test = 0;
const text = () => phone.drafts.get(key)?.text;
const type = (value: string) => typeFeedDraft([key], key, value);
type Send = Parameters<typeof sendFeedDrafts>[0]["send"];
const send = (answer: Send, { connected = true, knowsRepeats = true } = {}) =>
  sendFeedDrafts({ draftKeys: [key], connected, knowsRepeats, send: answer });
const ok: Send = async () => AsyncResult.success(undefined);
const failed =
  (error: unknown): Send =>
  async () =>
    AsyncResult.failure(Cause.fail(error));
const lost = failed({ _tag: "RpcClientError" });
/** What the page shows after a restart: only what is stored with the draft. */
const state = (knowsRepeats = true) =>
  feedSending({
    attempt: null,
    request: phone.drafts.get(key)?.feedRequest,
    texts: [text() ?? ""],
    connected: true,
    knowsRepeats,
  });

beforeEach(() => {
  key = `office:feed-answer:reports:${(test += 1)}`;
  phone.drafts.clear();
  phone.ids = 0;
  type("Forty left?");
});

it("sends once however often it is tapped", async () => {
  let finish = () => {};
  const answer = vi.fn<Send>(async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return AsyncResult.success(undefined);
  });
  const first = send(answer);
  expect(await send(answer)).toBe(false);
  await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1));
  finish();
  expect(await first).toBe(true);
  expect(text()).toBe("");
  expect(state()).toBeNull();
});

it.each(["Forty left? And rent", "Forty left?!", "Nothing", ""])(
  "leaves a text changed while it was sent alone: %j",
  async (changed) => {
    expect(
      await send(async () => {
        type(changed);
        return AsyncResult.success(undefined);
      }),
    ).toBe(true);
    expect(text()).toBe(changed);
    expect(state()).toBeNull();
  },
);

it("stores the id before it sends, and repeats the same text under it", async () => {
  const ids: string[] = [];
  await send(async (texts, id) => {
    ids.push(id);
    expect(phone.stored).toContain(id);
    return lost(texts, id);
  });
  expect(text()).toBe("Forty left?");
  expect(state()).toEqual({ status: "unknown", safe: true });

  await send(async (texts, id) => {
    ids.push(id);
    return ok(texts, id);
  });
  expect(ids).toEqual(["request-1", "request-1"]);
  expect(state()).toBeNull();
});

it("warns about an earlier try once the text is another one, or the server knows no repeats", async () => {
  await send(lost);
  expect(state(false)).toEqual({ status: "unknown", safe: false });
  type("Fifty left?");
  expect(state()).toEqual({ status: "unknown", safe: false });
  const answer = vi.fn(ok);
  await send(answer);
  expect(answer).toHaveBeenCalledWith(["Fifty left?"], "request-2");
});

it("asks before a repeat when the first try went to a server that kept no ids, also after its upgrade", async () => {
  await send(lost, { knowsRepeats: false });
  // The computer was upgraded since, so the server knows repeats now.
  expect(state(true)).toEqual({ status: "unknown", safe: false });
  const answer = vi.fn(lost);
  await send(answer);
  expect(answer).toHaveBeenCalledWith(["Forty left?"], "request-2");
  // That second try left its id there.
  expect(state(true)).toEqual({ status: "unknown", safe: true });
});

it("keeps the text and asks when its id stands for something else on the server", async () => {
  await send(failed(new ChannelError({ reason: "request-mismatch" })));
  expect(text()).toBe("Forty left?");
  expect(state()).toEqual({ status: "unknown", safe: false });
  const answer = vi.fn(ok);
  await send(answer);
  expect(answer).toHaveBeenCalledWith(["Forty left?"], "request-2");
});

it("keeps the warning when the next try never leaves or an older server refuses it", async () => {
  await send(lost);
  await send(ok, { connected: false });
  await send(failed({ _tag: "EnvironmentRpcUnavailableError" }));
  expect(state()).toEqual({ status: "unknown", safe: true });
  const refused = failed(new ChannelError({ reason: "rate-limited" }));
  await send(refused, { knowsRepeats: false });
  expect(state()).not.toBeNull();
  // A server that knows repeats would have recognized one, so its refusal settles the question.
  await send(refused);
  expect(state()).toBeNull();
  expect(text()).toBe("Forty left?");
});

it("forgets a lost send once its text was emptied by hand", async () => {
  await send(lost);
  type("");
  expect(state()).toBeNull();
});

it("asks nobody without a connection, and says so only while there is none", async () => {
  const answer = vi.fn(ok);
  expect(await send(answer, { connected: false })).toBe(false);
  expect(answer).not.toHaveBeenCalled();
  const offline = (connected: boolean) =>
    feedSending({
      attempt: { status: "offline" },
      request: undefined,
      texts: ["Forty left?"],
      connected,
      knowsRepeats: true,
    });
  expect(offline(false)).toEqual({ status: "offline" });
  expect(offline(true)).toBeNull();
});

it("tells a repeat whose post was deleted since from other refusals", () => {
  const result = (error: unknown) => AsyncResult.failure(Cause.fail(error)) as never;
  expect(feedPostDeleted(result(new ChannelError({ reason: "post-not-found" })))).toBe(true);
  expect(feedPostDeleted(result(new ChannelError({ reason: "channel-not-found" })))).toBe(false);
});
