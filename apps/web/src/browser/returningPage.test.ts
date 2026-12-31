import { type PreviewSessionSnapshot, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  pageToReturn,
  readReturningPage,
  rememberShownFile,
  type ReturningPage,
} from "./returningPage";

const snapshot = (
  navStatus: PreviewSessionSnapshot["navStatus"],
  extra: Partial<PreviewSessionSnapshot> = {},
): PreviewSessionSnapshot => ({
  threadId: "thread-1",
  tabId: "tab_1_run-1",
  navStatus,
  canGoBack: false,
  canGoForward: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});
const shown = (url: string, extra?: Partial<PreviewSessionSnapshot>) =>
  snapshot({ _tag: "Success", url, title: "Example" }, extra);
const saved = (url: string): ReturningPage => pageToReturn(shown(url), "run-1", null)!;

describe("pageToReturn", () => {
  it("keeps everything the page needs to open again as it was", () => {
    const viewport = { _tag: "freeform", width: 800, height: 600 } as const;
    expect(
      pageToReturn(
        shown("https://example.com/list?q=a+b&page=2#row-7", {
          viewport,
          profileId: "work",
          zoomFactor: 1.25,
          colorScheme: "dark",
          automationOwner: "agent-thread",
          reveal: true,
        }),
        "run-1",
        null,
      ),
    ).toEqual({
      url: "https://example.com/list?q=a+b&page=2#row-7",
      title: "Example",
      viewport,
      profileId: "work",
      zoomFactor: 1.25,
      colorScheme: "dark",
      serverEpoch: "run-1",
    });
  });

  it("keeps nothing of a tab whose name the next run may give to another", () => {
    expect(
      pageToReturn(shown("https://example.com/", { tabId: "tab_1" }), "run-1", null),
    ).toBeNull();
  });

  it("never keeps a private page", () => {
    expect(
      pageToReturn(shown("https://example.com/", { profileId: "incognito" }), "run-1", null),
    ).toBeNull();
  });

  it("keeps the last address while the next one loads, and one that could not be reached", () => {
    const before = saved("https://example.com/a");
    const loading = snapshot({ _tag: "Loading", url: "https://example.com/b", title: "" });
    expect(pageToReturn(loading, "run-1", before)?.url).toBe("https://example.com/a");
    const failed = snapshot({
      _tag: "LoadFailed",
      url: "http://localhost:5173/",
      title: "",
      code: -102,
      description: "Connection refused",
    });
    expect(pageToReturn(failed, "run-1", before)?.url).toBe("http://localhost:5173/");
  });

  it.each([
    "https://app.example.com/callback?code=abc&state=xyz",
    "https://app.example.com/callback#access_token=abc&token_type=bearer",
    "https://app.example.com/callback?id_token=abc",
    "https://app.example.com/saml?SAMLResponse=abc",
  ])("keeps the address before a sign-in's own: %s", (url) => {
    expect(pageToReturn(shown(url), "run-1", saved("https://app.example.com/home"))?.url).toBe(
      "https://app.example.com/home",
    );
    const first = pageToReturn(shown(url), "run-1", null);
    expect(JSON.stringify(first)).not.toMatch(/abc|xyz/);
  });

  it.each([
    "https://docs.example.com/search?code=react",
    "https://example.com/?state=idaho",
    "https://example.com/token/list?sort=code",
  ])("cuts nothing from an address that only looks similar: %s", (url) => {
    expect(saved(url).url).toBe(url);
  });

  it.each(["about:blank", "file:///home/user/notes.html", "javascript:alert(1)"])(
    "keeps no address that is not a web page: %s",
    (url) => {
      expect(pageToReturn(shown(url), "run-1", null)).toBeNull();
    },
  );
});

describe("a file shown from Weavewing", () => {
  const signed = (value: string) => `http://localhost:3773/api/assets/${value}.c2ln/report.html`;
  const file = {
    _tag: "workspace-file",
    threadId: ThreadId.make("thread-1"),
    path: "out/report.html",
  } as const;

  it("is kept by its path, never by its signed address, also after a reload", () => {
    rememberShownFile(signed("Zmlyc3Q"), file);
    const page = pageToReturn(shown(signed("Zmlyc3Q")), "run-1", null);
    expect(page).toMatchObject({ url: "out/report.html", file });
    expect(JSON.stringify(page)).not.toContain("Zmlyc3Q");
    expect(readReturningPage(JSON.parse(JSON.stringify(page)))).toEqual(page);
    // A reloaded window has not seen the address, but the tab kept its file.
    expect(pageToReturn(shown(signed("dW5rbm93bg")), "run-1", page)).toEqual(page);
  });

  it("does not come back when nobody knows the file", () => {
    expect(pageToReturn(shown(signed("dW5rbm93bg")), "run-1", null)).toBeNull();
    const before = saved("https://example.com/");
    expect(pageToReturn(shown(signed("dW5rbm93bg")), "run-1", before)).toBeNull();
  });

  it("is not confused with another site's own files", () => {
    const url = "https://example.com/api/assets/logo/large.html";
    expect(saved(url).url).toBe(url);
  });
});

describe("readReturningPage", () => {
  it("reads back what was saved", () => {
    const page = saved("https://example.com/");
    expect(readReturningPage(JSON.parse(JSON.stringify(page)))).toEqual(page);
  });

  it.each([
    null,
    "https://example.com/",
    {},
    { url: 7, serverEpoch: "run-1" },
    { url: "javascript:alert(1)", title: "", serverEpoch: "run-1" },
    { url: "https://example.com/", title: "", serverEpoch: "" },
    { url: "https://example.com/", title: "", serverEpoch: "run-1", profileId: "incognito" },
  ])("gives up on an entry it cannot read: %j", (entry) => {
    expect(readReturningPage(entry)).toBeNull();
  });
});
