import { Alert, Linking } from "react-native";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { confirmFeedDestination, parseFeedDestination } from "../../lib/feedLinkDestination";
import { openFeedLink } from "./openFeedLink";

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Linking: { openURL: vi.fn(async () => {}) },
}));

beforeEach(() => vi.clearAllMocks());

const confirmingLinks: readonly (readonly [string, string])[] = [
  ["https://other.example/login", "https://bank.example/login"],
  ...[
    '"https://bank.example/login"',
    "“bank.example”",
    "bank.example, sign in",
    "bank.example. Sign in",
    "bank.example!",
    "Login:bank.example",
    "[bank.example]",
    "'bank.example'",
    "→bank.example",
    "https:bank.example",
    "https:/bank.example",
    "bank。example",
    "bank．example",
    "bank｡example",
    "support@bank.example",
  ].map((label) => ["https://other.example/login", label] as const),
  ["https://other.example/login", "bank.example"],
  ["https://other.example/login", "Go to https://bank.example/login"],
  ["https://example.test:8443", "https://example.test"],
  ["https://example.test", "Report\u202E"],
  ["https://example.test", "Run\u200B 42"],
  ["https://example.test/a\u200D", "Report"],
  ["http://x.test@other.example", "Report"],
  ["http://x.test\\@other.example", "Report"],
  ["https://192.0.2.1/report", "Report"],
  ["https://[2001:db8::1]/report", "Report"],
  ["https://xn--bcher-kva.example/report", "Report"],
];

it.each(confirmingLinks)(
  "confirms the normalized destination for %s with label %s",
  (raw, label) => {
    const destination = parseFeedDestination(raw);
    expect(destination).not.toBeNull();
    if (!destination) return;
    expect(confirmFeedDestination(destination, [label])).toBe(true);
    openFeedLink(raw, [label]);
    expect(Linking.openURL).not.toHaveBeenCalled();
    const [title, message, actions] = vi.mocked(Alert.alert).mock.calls[0]!;
    expect(title).toContain(destination.host);
    expect(message).toBe(destination.url);
    expect(actions?.map((item) => item.text)).toEqual(["Cancel", "Open"]);
    actions?.find((item) => item.text === "Open")?.onPress?.();
    expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith(destination.url);
  },
);

it.each(["Report 42", "Version 1.20", "example.test", "https://example.test/report"])(
  "opens an ordinary link labeled %s directly",
  (label) => {
    openFeedLink("HTTPS://EXAMPLE.TEST/report", [label]);
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(Linking.openURL).toHaveBeenCalledExactlyOnceWith("https://example.test/report");
  },
);

it.each([
  "file:///example",
  "javascript:alert(1)",
  "intent://example",
  "tel:123",
  "https://[",
  "/relative",
])("rejects %s without opening or prompting", (url) => {
  openFeedLink(url, ["Report"]);
  expect(Linking.openURL).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it("confirms when the native tap cannot identify the label", () => {
  openFeedLink("https://example.test");
  expect(Alert.alert).toHaveBeenCalledOnce();
  expect(Linking.openURL).not.toHaveBeenCalled();
});

it("confirms when any occurrence of the tapped target misstates its host", () => {
  openFeedLink("https://example.test/report", ["Report", "other.example"]);
  expect(Alert.alert).toHaveBeenCalledOnce();
  expect(Linking.openURL).not.toHaveBeenCalled();
});

it("confirms a non-ASCII authority even when the URL runtime leaves the hostname unchanged", () => {
  const NativeURL = URL;
  try {
    vi.stubGlobal(
      "URL",
      class extends NativeURL {
        override get hostname() {
          return "bаnk.example";
        }
        override get host() {
          return "bаnk.example";
        }
      },
    );
    const destination = parseFeedDestination("https://bаnk.example");
    expect(destination?.needsConfirmation).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
