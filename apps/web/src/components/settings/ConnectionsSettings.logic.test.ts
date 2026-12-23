import { type DesktopWslState, EnvironmentId } from "@weave/contracts";
import { createAdvertisedEndpoint } from "@weave/shared/advertisedEndpoint";
import { buildPairingAppLink } from "@weave/shared/remote";
import { describe, expect, it, vi } from "vite-plus/test";
import { presentClientLabel } from "~/connection/clientMetadata";
import {
  applyWslEnableSelection,
  describeTailcatStatus,
  isProtectedPairingEndpoint,
  isServerNetworkAccessible,
  networkAccessWithoutEndpointDescription,
  parseManualDesktopSshTarget,
  parseRemotePairingFields,
  pairingEndpointOptions,
  remoteAccessRouteStates,
  resolveAccessEnvironmentId,
  resolveTailscaleServeBaseUrl,
  selectQrEndpointOption,
  selectPairingEndpoint,
  selectPeerPairingEndpoint,
  serverPairingEndpoints,
  resolveAdvertisedEndpointPairingUrl,
  togglePairingScopeSelection,
} from "./ConnectionsSettings.logic";

it.each([
  {
    label: "WSL with Tailscale",
    desktopLocal: true,
    hasTailnet: true,
    expected: ["private-network"],
  },
  { label: "WSL without Tailscale", desktopLocal: true, hasTailnet: false, expected: [] },
  {
    label: "remote environment",
    desktopLocal: false,
    hasTailnet: true,
    expected: ["lan", "lan", "private-network"],
  },
  {
    label: "remote environment without Tailscale",
    desktopLocal: false,
    hasTailnet: false,
    expected: ["lan", "lan"],
  },
] as const)("builds pairing routes for $label", ({ desktopLocal, hasTailnet, expected }) => {
  const directEndpoints = [
    { kind: "lan", httpBaseUrl: "http://172.30.64.1:3774/" },
    { kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" },
    { kind: "tailnet", httpBaseUrl: "http://100.84.12.7:3774/" },
  ] as const;
  const endpoints = serverPairingEndpoints(
    directEndpoints.filter((endpoint) => hasTailnet || endpoint.kind !== "tailnet"),
    desktopLocal,
  );
  expect(endpoints.map((endpoint) => endpoint.reachability)).toEqual(expected);
  const selected = selectPairingEndpoint(endpoints);
  if (expected.length === 0) {
    expect(selected).toBeNull();
  } else if (desktopLocal) {
    expect(resolveAdvertisedEndpointPairingUrl(selected!, "test-token")).toBe(
      "http://100.84.12.7:3774/pair#token=test-token",
    );
    expect(selected?.compatibility.hostedHttpsApp).toBe("mixed-content-blocked");
  }
  expect(serverPairingEndpoints([], desktopLocal)).toEqual([]);
});

it("keeps Tailcat as its own choice, apart from the direct addresses", () => {
  const directEndpoints = serverPairingEndpoints(
    [
      { kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" },
      { kind: "tailnet", httpBaseUrl: "http://100.84.12.7:3774/" },
    ],
    false,
  );
  const local = createAdvertisedEndpoint({
    provider: directEndpoints[0]!.provider,
    source: directEndpoints[0]!.source,
    id: "desktop-core:loopback:http",
    label: "This machine",
    httpBaseUrl: "http://127.0.0.1:3774/",
    reachability: "loopback",
  });
  const { direct, relay } = pairingEndpointOptions(
    [local, ...directEndpoints],
    "test-token",
    true,
    { state: "running", address: "tcAddress" },
  );
  expect(direct.map(({ url }) => url)).toEqual([
    "http://127.0.0.1:3774/pair#token=test-token",
    "http://192.168.1.42:3774/pair#token=test-token",
    "http://100.84.12.7:3774/pair#token=test-token",
  ]);
  expect(direct[0]?.qrShareable).toBe(false);
  expect(relay).toMatchObject({
    url: "http://127.0.0.1/pair#token=test-token&tailcat=tcAddress",
    qrShareable: true,
  });
});

it("passes a pasted Tailcat link intact to desktop onboarding", () => {
  const { relay } = pairingEndpointOptions([], "test-token", true, {
    state: "running",
    address: "tcAddress",
  });
  expect(parseRemotePairingFields({ host: relay.url!, pairingCode: "" })).toEqual({
    pairingUrl: relay.url,
  });
  expect(
    parseRemotePairingFields({
      host: "http://192.168.1.42:3774/pair#token=test-token",
      pairingCode: "",
    }),
  ).toEqual({ host: "http://192.168.1.42:3774", pairingCode: "test-token" });
  // The link that opens the installed app also works pasted into any other window.
  expect(
    parseRemotePairingFields({
      host: buildPairingAppLink("http://192.168.1.42:3774/pair#token=test-token"),
      pairingCode: "",
    }),
  ).toEqual({ host: "http://192.168.1.42:3774", pairingCode: "test-token" });
});

it.each([
  { enabled: false, status: { state: "running", address: "tcStale" }, detail: /off/ },
  { enabled: true, status: { state: "not-installed" }, detail: /missing/ },
  { enabled: true, status: { state: "failed" }, detail: /retrying/ },
  { enabled: true, status: { state: "disallowed" }, detail: /organization/ },
  { enabled: true, status: { state: "starting" }, detail: /Waiting/ },
] as const)(
  "disables Tailcat sharing when $status.state and enabled is $enabled",
  ({ enabled, status, detail }) => {
    const { relay } = pairingEndpointOptions([], "test-token", enabled, status);
    expect(relay.url).toBeNull();
    expect(relay.qrShareable).toBe(false);
    expect(relay.detail).toMatch(detail);
  },
);

it.each([
  {
    label: "a Tailscale route listed after a LAN route",
    routes: [
      { kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" },
      { kind: "tailnet", httpBaseUrl: "http://100.84.12.7:3774/" },
    ],
    expected: { origin: "http://100.84.12.7:3774", protected: true },
  },
  {
    label: "an HTTPS route listed after a LAN route",
    routes: [
      { kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" },
      { kind: "lan", httpBaseUrl: "https://peer.example.test/" },
    ],
    expected: { origin: "https://peer.example.test", protected: true },
  },
  {
    label: "only a LAN route",
    routes: [{ kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" }],
    expected: { origin: "http://192.168.1.42:3774", protected: false },
  },
  { label: "no route", routes: [], expected: null },
] as const)("picks a peer's pairing route with $label", ({ routes, expected }) => {
  const selected = selectPeerPairingEndpoint(serverPairingEndpoints(routes, false));
  expect(
    selected && {
      origin: new URL(selected.httpBaseUrl).origin,
      protected: isProtectedPairingEndpoint(selected),
    },
  ).toEqual(expected);
});

describe("session client labels", () => {
  it("names stored desktop and web sessions by this app's brand", () => {
    expect(presentClientLabel("Weavewing Desktop")).toBe("Weavewing Desktop");
    expect(presentClientLabel("Weavewing Web")).toBe("Weavewing Web");
  });

  it("shows any other label as the device sent it", () => {
    expect(presentClientLabel("Pixel 9")).toBe("Pixel 9");
  });
});

describe("togglePairingScopeSelection", () => {
  it.each([
    {
      label: "adds terminal:read when terminal:operate is selected",
      current: ["orchestration:read"],
      scope: "terminal:operate",
      checked: true,
      expected: ["orchestration:read", "terminal:operate", "terminal:read"],
    },
    {
      label: "drops terminal:operate when terminal:read is cleared",
      current: ["terminal:read", "terminal:operate", "orchestration:read"],
      scope: "terminal:read",
      checked: false,
      expected: ["orchestration:read"],
    },
    {
      label: "keeps terminal:read when terminal:operate is cleared",
      current: ["terminal:read", "terminal:operate"],
      scope: "terminal:operate",
      checked: false,
      expected: ["terminal:read"],
    },
    {
      label: "toggles unrelated scopes on their own",
      current: ["terminal:read"],
      scope: "filesystem:read",
      checked: true,
      expected: ["terminal:read", "filesystem:read"],
    },
  ] as const)("$label", ({ current, scope, checked, expected }) => {
    expect(togglePairingScopeSelection(current, scope, checked)).toEqual(expected);
  });
});

describe("parseManualDesktopSshTarget", () => {
  it.each(["22.5", "1e3", "2222garbage"])("rejects explicit port %j", (port) => {
    expect(() => parseManualDesktopSshTarget({ host: "devbox", username: "", port })).toThrow(
      "SSH port must be between 1 and 65535.",
    );
  });
});

describe("resolveTailscaleServeBaseUrl", () => {
  it.each([
    ["https://host.tail.ts.net:441/", 443, "https://host.tail.ts.net"],
    ["https://host.tail.ts.net:441/", 444, "https://host.tail.ts.net:444"],
  ] as const)("previews %s on port %i", (httpBaseUrl, port, expected) => {
    expect(resolveTailscaleServeBaseUrl({ httpBaseUrl }, port, true)).toBe(expected);
  });

  it("returns null without a pending endpoint", () => {
    expect(resolveTailscaleServeBaseUrl(null, 443, true)).toBeNull();
  });

  it.each([
    ["https://host.tail.ts.net:441/", 0, false],
    ["not a URL", 443, true],
  ] as const)("preserves %s when port %i cannot be previewed", (httpBaseUrl, port, isPortValid) => {
    expect(resolveTailscaleServeBaseUrl({ httpBaseUrl }, port, isPortValid)).toBe(httpBaseUrl);
  });
});

const baseWslState: DesktopWslState = {
  enabled: false,
  distro: null,
  available: true,
  wslOnly: true,
  distros: [],
  preflightError: null,
};

describe("applyWslEnableSelection", () => {
  it("clears WSL-only and updates the distro before enabling both backends", async () => {
    const calls: Array<string> = [];
    let persistedWslOnly = true;
    let persistedDistro: string | null = "Ubuntu";
    const setWslDistro = vi.fn(async (distro: string | null) => {
      calls.push(`setWslDistro:${distro ?? "default"}`);
      persistedDistro = distro;
      return { ...baseWslState, distro, wslOnly: persistedWslOnly };
    });
    const setWslBackendEnabled = vi.fn(async (enabled: boolean) => {
      calls.push(`setWslBackendEnabled:${enabled}`);
      return {
        ...baseWslState,
        enabled,
        distro: persistedDistro,
        wslOnly: persistedWslOnly,
      };
    });
    const setWslOnly = vi.fn(async (enabled: boolean) => {
      calls.push(`setWslOnly:${enabled}`);
      persistedWslOnly = enabled;
      return { ...baseWslState, distro: persistedDistro, wslOnly: enabled };
    });

    const state = await applyWslEnableSelection({
      bridge: { setWslDistro, setWslBackendEnabled, setWslOnly },
      mode: "both",
      nextDistro: "Debian",
      persistedDistro: "Ubuntu",
    });

    expect(calls).toEqual(["setWslOnly:false", "setWslDistro:Debian", "setWslBackendEnabled:true"]);
    expect(state).toMatchObject({ enabled: true, distro: "Debian", wslOnly: false });
  });
});

describe("selectQrEndpointOption", () => {
  const options = [
    {
      id: "desktop-loopback:4780",
      preferenceKey: "desktop-core:loopback:http",
      qrShareable: false,
    },
    {
      id: "tailscale-ip:http://100.84.12.7:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "tailscale-ip:http://100.84.12.8:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "desktop-lan:http://192.168.1.42:4780",
      preferenceKey: "desktop-core:lan:http",
      qrShareable: true,
    },
  ];

  it("resolves an explicit selection by unique endpoint id, not the shared preference key", () => {
    expect(selectQrEndpointOption(options, "tailscale-ip:http://100.84.12.8:4780", null)?.id).toBe(
      "tailscale-ip:http://100.84.12.8:4780",
    );
  });

  const loopback = options[0]!;
  const relay = { id: "tailcat", preferenceKey: "tailcat", qrShareable: true, via: "tailcat" };

  it("falls back to Tailcat, never loopback, when no direct address can be shared", () => {
    expect(selectQrEndpointOption([loopback, relay], null, null)?.id).toBe("tailcat");
    expect(selectQrEndpointOption([loopback, relay], null, "desktop-core:loopback:http")?.id).toBe(
      "tailcat",
    );
    expect(
      selectQrEndpointOption([loopback, { ...relay, qrShareable: false }], null, null)?.id,
    ).toBe(loopback.id);
  });

  it("prefers a direct address over Tailcat unless Tailcat is the route asked for", () => {
    expect(selectQrEndpointOption([...options, relay], null, null)?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
    expect(selectQrEndpointOption([...options, relay], null, null, "tailcat")?.id).toBe("tailcat");
    expect(selectQrEndpointOption([...options, relay], null, "tailcat")?.id).toBe("tailcat");
    // A route that is not available falls through to the usual order.
    expect(selectQrEndpointOption([...options, relay], null, null, "lan")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });

  it("skips non-QR-shareable options in the fallback so the panel never opens on loopback", () => {
    expect(selectQrEndpointOption(options, "tailscale-ip:gone", "nope")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });
});

describe("remoteAccessRouteStates", () => {
  const endpoints = serverPairingEndpoints(
    [
      { kind: "lan", httpBaseUrl: "http://192.168.1.42:3774/" },
      { kind: "tailnet", httpBaseUrl: "http://100.84.12.7:3774/" },
    ],
    false,
  );

  it("reports each route that can carry a pairing link, with its address", () => {
    expect(
      remoteAccessRouteStates(endpoints, true, { state: "running", address: "tcA" }).map(
        ({ via, on }) => [via, on],
      ),
    ).toEqual([
      ["lan", true],
      ["tailnet", true],
      ["tailcat", true],
    ]);
    expect(remoteAccessRouteStates(endpoints, false, undefined)[1]?.address).toBe(
      "http://100.84.12.7:3774/",
    );
  });

  it("counts an address nothing listens on, and a stopped Tailcat, as off", () => {
    const detected = endpoints.map((endpoint) => ({ ...endpoint, status: "unavailable" as const }));
    expect(
      remoteAccessRouteStates(detected, true, { state: "failed" }).some((route) => route.on),
    ).toBe(false);
    expect(remoteAccessRouteStates([], false, { state: "running", address: "tcA" })[2]?.on).toBe(
      false,
    );
  });
});

describe("resolveAccessEnvironmentId", () => {
  const primary = EnvironmentId.make("primary");
  const service = EnvironmentId.make("service");
  const laptop = EnvironmentId.make("laptop");
  it.each([
    {
      label: "defaults to the primary environment",
      primaryEnvironmentId: primary,
      environments: [
        { environmentId: primary, connected: true },
        { environmentId: service, connected: true },
      ],
      selected: null,
      expected: primary,
    },
    {
      label: "falls back to a connected saved environment without a primary",
      primaryEnvironmentId: null,
      environments: [
        { environmentId: laptop, connected: false },
        { environmentId: service, connected: true },
      ],
      selected: null,
      expected: service,
    },
    {
      label: "keeps an explicit choice",
      primaryEnvironmentId: primary,
      environments: [
        { environmentId: primary, connected: true },
        { environmentId: laptop, connected: false },
      ],
      selected: laptop,
      expected: laptop,
    },
    {
      label: "drops a choice that is no longer listed",
      primaryEnvironmentId: null,
      environments: [{ environmentId: service, connected: true }],
      selected: laptop,
      expected: service,
    },
    {
      label: "has nothing to show without environments",
      primaryEnvironmentId: null,
      environments: [],
      selected: null,
      expected: null,
    },
  ])("$label", ({ primaryEnvironmentId, environments, selected, expected }) => {
    expect(resolveAccessEnvironmentId({ primaryEnvironmentId, environments, selected })).toBe(
      expected,
    );
  });
});

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: [], expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
    { authPolicy: null, directEndpoints: served, expected: false },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("networkAccessWithoutEndpointDescription", () => {
  it("says the computer is offline and recovers by itself when it has no network address", () => {
    expect(networkAccessWithoutEndpointDescription({ endpointUrl: null })).toBe(
      "This computer has no network address yet. Devices can connect as soon as it joins a network, without a restart.",
    );
  });

  it("names the LAN address when there is one", () => {
    expect(
      networkAccessWithoutEndpointDescription({ endpointUrl: "http://192.168.1.20:3773" }),
    ).toBe("Reachable at http://192.168.1.20:3773");
  });
});

it.each([
  { enabled: false, status: { state: "running", address: "tcA" }, expected: null },
  { enabled: true, status: undefined, expected: "Starting tailcat…" },
  { enabled: true, status: { state: "not-installed" }, expected: /brew install tailcat/ },
  { enabled: true, status: { state: "failed" }, expected: /Retrying/ },
  {
    enabled: true,
    status: { state: "running", address: "tcA" },
    expected: /no other route is on/,
  },
] as const)("describes tailcat as $expected", ({ enabled, status, expected }) => {
  const described = describeTailcatStatus(enabled, status);
  if (expected === null || typeof expected === "string") expect(described).toBe(expected);
  else expect(described).toMatch(expected);
});
