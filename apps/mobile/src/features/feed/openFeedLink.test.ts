import { Alert, Linking } from "react-native";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { parseFeedDestination } from "../../lib/feedLinkDestination";
import { openFeedDestination, openFeedLink } from "./openFeedLink";

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn(async () => {}) },
}));

beforeEach(() => vi.clearAllMocks());

function expectConfirmation(url: string) {
  expect(Linking.openURL).not.toHaveBeenCalled();
  const [title, message, actions] = vi.mocked(Alert.alert).mock.calls[0]!;
  expect(title).toBe(`Open ${new URL(url).host}?`);
  expect(message).toBe(url);
  expect(actions?.map((item) => item.text)).toEqual(["Cancel", "Open"]);
  actions?.find((item) => item.text === "Open")?.onPress?.();
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(message);
}

it.each([
  ["https://example.test/report", "https://example.test/report"],
  ["https://example.test/report", "  https://example.test/report\n"],
  ["https://github.com/o/r/blob/main/README.md", "https://github.com/o/r/blob/main/README.md"],
  ["HTTPS://EXAMPLE.TEST/report", "https://Example.Test/report"],
  ["https://example.test", "https://example.test/"],
  ["https://example.test/a?b=1#c", "https://example.test/a?b=1#c"],
])("opens %s directly when its label is the same URL", (url, label) => {
  openFeedLink(url, [label]);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(parseFeedDestination(url)?.url);
});

it.each([
  ["https://example.test/report", ["docs"]],
  ["https://example.test/report", ["README.md"]],
  ["https://example.test/report", ["bank.example"]],
  ["https://example.test/report", ["bank․example"]],
  ["https://example.test/report", ["bank. example"]],
  ["https://example.test/report", ["bank", ".example"]],
  ["https://example.test/report", ["https://example.test/report", "Report"]],
  ["http://example.test/report", ["https://example.test/report"]],
  ["https://example.test/report", ["https://example.test:8443/report"]],
  ["https://example.test/report", ["https://other.test/report"]],
  ["https://example.test/report", ["https://example.test/report/"]],
  ["https://example.test/report", ["https://example.test/report?x=1"]],
  ["https://example.test/report", ["https://example.test/report#x"]],
  ["https://example.test/report", ["https://exаmple.test/report"]],
  ["https://example.test/report", ["https://example.test/re​port"]],
  ["https://example.test/report", ["https://example.test/re\tport"]],
  ["https://example.test/report", []],
  ["https://u@example.test/report", ["https://u@example.test/report"]],
  ["https://xn--bcher-kva.example/report", ["https://xn--bcher-kva.example/report"]],
  ["https://192.0.2.1/report", ["https://192.0.2.1/report"]],
  ["https://[2001:db8::1]/report", ["https://[2001:db8::1]/report"]],
  ["https://example.test/a‍", ["https://example.test/a‍"]],
] as const)("confirms %s labeled %j before opening it", (url, labels) => {
  openFeedLink(url, labels);
  expectConfirmation(parseFeedDestination(url)!.url);
});

it.each([
  "file:///example",
  "javascript:alert(1)",
  "intent://example",
  "tel:123",
  "https://[",
  "/relative",
])("rejects %s without opening or prompting", (url) => {
  openFeedLink(url, [url]);
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it("opens a post's link button directly unless its destination is suspicious", () => {
  openFeedDestination(parseFeedDestination("https://example.test/report")!);
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith("https://example.test/report");
  vi.clearAllMocks();
  openFeedDestination(parseFeedDestination("https://xn--bcher-kva.example/report")!);
  expectConfirmation("https://xn--bcher-kva.example/report");
});

it.each(["bаnk.example", "bank\u{1D41A}.example"])(
  "confirms the non-ASCII authority %s even when the URL runtime leaves it unchanged",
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
      expect(parseFeedDestination(`https://${hostname}`)?.needsConfirmation).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
