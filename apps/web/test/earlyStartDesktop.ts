import {
  AuthStandardClientScopes,
  type DesktopBridge,
  type DesktopEnvironmentBootstrap,
  EnvironmentId,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
} from "@weave/contracts";

// Import this first: the app opens connections as its modules load, and asks the desktop app then.

/** The server that `fakeEnvironment` plays. */
export const HOST = EnvironmentId.make("environment-render");
export const NOTES_KEY = "weave:confirmed-sign-ins:v1";

const { origin } = window.location;
export const ownMachine: DesktopEnvironmentBootstrap = {
  id: PRIMARY_LOCAL_ENVIRONMENT_ID,
  label: "Windows",
  httpBaseUrl: origin,
  wsBaseUrl: origin.replace(/^http/, "ws"),
  bootstrapToken: "token",
};

export const WSL = EnvironmentId.make("environment-wsl");
export const wslMachine = {
  id: "wsl:default",
  label: "WSL (Ubuntu)",
  runningDistro: "Ubuntu",
  httpBaseUrl: "http://wsl.test/",
  wsBaseUrl: "ws://wsl.test/",
  bootstrapToken: "token",
  expectedEnvironmentId: WSL,
};

/** WSL's server is up, and does not take the sign-in of this app. */
export const refuseWsl =
  (reason: "invalid_credential" | "expired_credential" | "revoked_credential") => (url: URL) =>
    url.pathname === "/.well-known/weave/environment"
      ? Response.json({
          environmentId: WSL,
          label: "WSL",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "1.0.0",
          capabilities: { repositoryIdentity: true },
        })
      : Response.json(
          {
            _tag: "EnvironmentAuthInvalidError",
            code: "auth_invalid",
            reason,
            traceId: "trace",
          },
          { status: 401 },
        );

/** WSL's server is up, takes the sign-in of this app, and says that it is `environmentId`. */
export const acceptWsl = (environmentId: EnvironmentId) => (url: URL) =>
  url.pathname === "/oauth/token"
    ? Response.json({
        access_token: "wsl-token",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "Bearer",
        expires_in: 3600,
        scope: AuthStandardClientScopes.join(" "),
      })
    : Response.json({
        environmentId,
        label: "WSL",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "1.0.0",
        capabilities: { repositoryIdentity: true },
      });

let nameHost = (_: string | null) => {};
const host = new Promise<string | null>((resolve) => (nameHost = resolve));

const readyListeners = new Set<() => void>();

/** What the desktop app says, and every request to a server that left the page since it loaded. */
export const desktop = {
  machines: [ownMachine] as ReadonlyArray<DesktopEnvironmentBootstrap>,
  requests: [] as Array<string>,
  /** What the desktop app says when the page asks for its token; null when the server rejected it. */
  token: (): Promise<string | null> => Promise.resolve("token"),
  /** The desktop app says that one of its servers is ready. */
  reportReady: () => readyListeners.forEach((listener) => listener()),
  /** Answers which server lies in this app's home. The start waits for it. */
  nameHost: (environmentId: string | null) => nameHost(environmentId),
};

const bridge: Partial<DesktopBridge> = {
  getLocalEnvironmentEnabled: () => true,
  getWindowZoomFactor: () => 1,
  getAppBranding: () => null,
  getClientPlatform: () => "win32",
  getSystemLocale: () => "en-US",
  getPreferredSystemLanguages: () => ["en-US"],
  getPrimaryPasteEnabled: () => false,
  getWindowFullscreenState: () => false,
  getHostEnvironmentId: () => host,
  getConnectionCatalog: async () => null,
  isConnectionCatalogUnreadable: async () => false,
  setConnectionCatalog: async () => true,
  getLocalEnvironmentBearerToken: () => desktop.token(),
  onLocalEnvironmentReady: (listener) => {
    readyListeners.add(listener);
    return () => void readyListeners.delete(listener);
  },
  getLocalEnvironmentBootstraps: () => desktop.machines,
};
// The rest of the desktop app stays silent: no events and no answers, and none of its parts.
const silent = (name: string) => () => (name.startsWith("on") ? () => {} : new Promise(() => {}));
Object.defineProperty(window, "desktopBridge", {
  configurable: true,
  value: new Proxy(bridge, {
    get: (known, name: string) =>
      !(name in known) && /^(on|get|set|sync)[A-Z]/.test(name)
        ? silent(name)
        : Reflect.get(known, name),
  }),
});
localStorage.setItem(NOTES_KEY, JSON.stringify([HOST]));

const { fetch } = globalThis;
globalThis.fetch = (input, init) => {
  const { pathname } = new URL(input instanceof Request ? input.url : String(input), origin);
  if (/^\/(api|oauth|\.well-known)\//.test(pathname)) desktop.requests.push(pathname);
  return fetch(input, init);
};
