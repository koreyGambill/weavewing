import { expect, it, vi } from "vite-plus/test";

import { feedLinkPrompt, opensDirectly, parseFeedDestination } from "./feedLinkDestination.ts";

const prompt = (url: string) => feedLinkPrompt(parseFeedDestination(url)!);

it("names a clean link's host and shows its whole URL", () => {
  expect(prompt("https://example.test/a?b=1#c")).toEqual({
    title: "example.test",
    warning: null,
    shown: "https://example.test/a?b=1#c",
    shortened: false,
  });
});

it.each([
  ["https://u@example.test/report", "example.test", "sign-in information"],
  ["https://example.test@evil.test/report", "evil.test", "sign-in information"],
  ["https://xn--bcher-kva.example/report", "xn--bcher-kva.example", "international characters"],
  ["https://192.0.2.1/report", "192.0.2.1", "numeric IP address"],
  ["https://[2001:db8::1]/report", "[2001:db8::1]", "numeric IP address"],
  ["https://example.test/a‍", "example.test", "invisible characters"],
])("warns about %s", (url, host, warning) => {
  const shown = prompt(url);
  expect(shown.title).toBe(host);
  expect(shown.warning).toContain(warning);
  expect(shown.shown).toBe(parseFeedDestination(url)!.url);
});

it("shortens a long URL in the middle", () => {
  const url = `https://example.test/${"a".repeat(400)}/end`;
  const shown = prompt(url);
  expect(shown.title).toBe("example.test");
  expect(shown.shown).toMatch(/^https:\/\/example\.test\/a+…a+\/end$/);
  expect(shown.shown.length).toBeLessThan(url.length);
  expect(shown.shortened).toBe(true);
});

it.each([
  "file:///example",
  "javascript:alert(1)",
  "intent://example",
  "tel:123",
  "https://[",
  "/relative",
])("rejects %s", (url) => {
  expect(parseFeedDestination(url)).toBeNull();
});

it.each(["bаnk.example", "bank\u{1D41A}.example"])(
  "warns about the non-ASCII authority %s even when the URL runtime leaves it unchanged",
  (hostname) => {
    const NativeURL = URL;
    try {
      vi.stubGlobal(
        "URL",
        class extends NativeURL {
          override get hostname() {
            return hostname;
          }
          override get host() {
            return hostname;
          }
        },
      );
      expect(parseFeedDestination(`https://${hostname}`)?.warning).toContain("international");
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("keeps the end of a long host in the title and the whole host in the shown URL", () => {
  const label = "a".repeat(63);
  const host = `accounts.good.example.${label}.${label}.${label}.evil.test`;
  const url = `https://${host}/${"p".repeat(120)}/ServiceLogin?continue=https://mail.good.example/mail/`;
  const shown = prompt(url);
  expect(shown.title).toBe(`…${host.slice(-47)}`);
  expect(shown.shown).toContain(`https://${host}/`);
  expect(shown.shortened).toBe(true);
});

it("opens a link directly only to exactly a host the user chose", () => {
  const direct = (url: string) => opensDirectly(parseFeedDestination(url)!, ["example.test"]);
  expect(direct("https://example.test/a?to=https://other.test")).toBe(true);
  expect(direct("HTTPS://EXAMPLE.TEST:443/a")).toBe(true);
});

it.each([
  ["another host", "https://other.test/"],
  ["a subdomain", "https://www.example.test/"],
  ["the host in front of another", "https://example.test.evil.test/"],
  ["another port", "https://example.test:8443/"],
  ["a final dot", "https://example.test./"],
  ["no encryption", "http://example.test/"],
  ["a user name", "https://user@example.test/"],
  ["the host as a user name", "https://example.test@evil.test/"],
  ["an empty user name", "https://@example.test/"],
  ["an invisible character", "https://example.test/a\u200d"],
  ["a look-alike letter", "https://ex\u0430mple.test/"],
  ["an encoded international name", "https://xn--bcher-kva.example/"],
  ["a numeric address", "https://192.0.2.1/"],
  ["a numeric address of version 6", "https://[2001:db8::1]/"],
])("always asks for %s", (_kind, url) => {
  const destination = parseFeedDestination(url)!;
  // Even with a list that names what the address shows, unless the host itself is another one.
  const chosen = destination.warning || url.startsWith("http:") ? destination.host : "example.test";
  expect(opensDirectly(destination, ["example.test", chosen])).toBe(false);
});
