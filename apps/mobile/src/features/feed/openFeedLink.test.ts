import { Alert, Linking } from "react-native";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { parseFeedDestination } from "../../lib/feedLinkDestination";
import { openFeedDestination, openFeedLink } from "./openFeedLink";

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn(async () => {}) },
}));

beforeEach(() => vi.clearAllMocks());

function confirmation() {
  expect(Linking.openURL).not.toHaveBeenCalled();
  const [title, message, actions] = vi.mocked(Alert.alert).mock.calls[0]!;
  expect(actions?.map((item) => item.text)).toEqual(["Cancel", "Open"]);
  const press = (text: string) => actions?.find((item) => item.text === text)?.onPress?.();
  return { title, paragraphs: message!.split("\n\n"), press };
}

it("asks before opening a clean body link and opens only on Open", () => {
  openFeedLink("https://example.test/a?b=1#c");
  const { title, paragraphs, press } = confirmation();
  expect(title).toBe("example.test");
  expect(paragraphs).toEqual(["https://example.test/a?b=1#c"]);
  press("Cancel");
  expect(Linking.openURL).not.toHaveBeenCalled();
  press("Open");
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith("https://example.test/a?b=1#c");
});

it.each([
  ["https://u@example.test/report", "example.test", "sign-in information"],
  ["https://example.test@evil.test/report", "evil.test", "sign-in information"],
  ["https://xn--bcher-kva.example/report", "xn--bcher-kva.example", "international characters"],
  ["https://192.0.2.1/report", "192.0.2.1", "numeric IP address"],
  ["https://[2001:db8::1]/report", "[2001:db8::1]", "numeric IP address"],
  ["https://example.test/a\u200D", "example.test", "invisible characters"],
])("warns about %s above its URL", (url, host, warning) => {
  openFeedLink(url);
  const { title, paragraphs, press } = confirmation();
  expect(title).toBe(host);
  expect(paragraphs).toHaveLength(2);
  expect(paragraphs[0]).toContain(warning);
  expect(paragraphs[1]).toBe(parseFeedDestination(url)!.url);
  press("Open");
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(paragraphs[1]);
});

it("shortens a long URL in the middle but opens all of it", () => {
  const url = `https://example.test/${"a".repeat(400)}/end`;
  openFeedLink(url);
  const { title, paragraphs, press } = confirmation();
  expect(title).toBe("example.test");
  expect(paragraphs[0]).toMatch(/^https:\/\/example\.test\/a+…a+\/end$/);
  expect(paragraphs[0]!.length).toBeLessThan(url.length);
  expect(paragraphs[1]).toContain("shortened");
  press("Open");
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(url);
});

it.each([
  "file:///example",
  "javascript:alert(1)",
  "intent://example",
  "tel:123",
  "https://[",
  "/relative",
])("rejects %s without opening or prompting", (url) => {
  openFeedLink(url);
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it("opens a post's link button directly unless its destination is suspicious", () => {
  openFeedDestination(parseFeedDestination("https://example.test/report")!);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith("https://example.test/report");
  vi.clearAllMocks();
  openFeedDestination(parseFeedDestination("https://xn--bcher-kva.example/report")!);
  confirmation().press("Open");
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith("https://xn--bcher-kva.example/report");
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

it("keeps the end of a long host in the title and the whole host in the message", () => {
  const label = "a".repeat(63);
  const host = `accounts.good.example.${label}.${label}.${label}.evil.test`;
  const url = `https://${host}/${"p".repeat(120)}/ServiceLogin?continue=https://mail.good.example/mail/`;
  openFeedLink(url);
  const { title, paragraphs, press } = confirmation();
  expect(title).toMatch(/^….{1,47}\.evil\.test$/);
  expect(paragraphs[0]).toContain(`https://${host}/`);
  expect(paragraphs[1]).toContain("shortened");
  press("Open");
  expect(Linking.openURL).toHaveBeenCalledWith(url);
});
