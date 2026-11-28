import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  type ConnectionRoute,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { expect, it } from "vite-plus/test";
import { tailnetPairingPage } from "./tailnetPairing";

function direct(httpBaseUrl: string, network?: "tailscale"): ConnectionRoute {
  const identity = {
    connectionId: httpBaseUrl,
    environmentId: EnvironmentId.make("desktop"),
    label: "Desktop",
  };
  return {
    target: new BearerConnectionTarget(identity),
    profile: Option.some(
      new BearerConnectionProfile({
        ...identity,
        httpBaseUrl,
        wsBaseUrl: httpBaseUrl.replace(/^http/u, "ws"),
        ...(network === undefined ? {} : { network }),
      }),
    ),
  };
}

it("uses a direct Tailscale route behind the active HTTPS route", () => {
  const https = direct("https://desk.example.ts.net/");
  const directTailnet = direct("http://100.82.10.21:3773/", "tailscale");
  expect(tailnetPairingPage({ ...https, enabled: true, alternateRoutes: [directTailnet] })).toBe(
    "http://100.82.10.21:3773/tailnet",
  );
});

it.each([
  "http://100.82.10.21:3773/",
  "http://127.0.0.1:3773/",
  "https://desk.example.ts.net/",
  "http://desk.example.com/",
])("does not open a pairing page for %s", (address) => {
  expect(tailnetPairingPage({ ...direct(address), enabled: true })).toBeNull();
});
