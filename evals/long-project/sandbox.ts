// Starts a real Weavewing server and its agents inside bubblewrap. Eval-only Node plumbing.
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type * as NodeStream from "node:stream";

const checkout = NodePath.resolve(import.meta.dirname, "../..");

/** The model providers. Sign-in hosts stay out, because a run must never renew a login. */
const ALLOWED_HOSTS = new Set(["api.anthropic.com", "chatgpt.com", "api.openai.com"]);

export const allowsTarget = (target: string) => {
  const match = /^([a-z0-9.-]+):443$/i.exec(target);
  return match !== null && ALLOWED_HOSTS.has(match[1]!.toLowerCase());
};

/** A CONNECT proxy on a Unix socket: the sandbox's only way out. Logs every target it is asked for. */
function openProxy(socketPath: string, log: string) {
  const proxy = NodeHttp.createServer((_request, response) => response.writeHead(403).end());
  proxy.on("connect", (request, client, head) => {
    const target = request.url ?? "";
    const allowed = allowsTarget(target);
    NodeFS.appendFileSync(
      log,
      `${JSON.stringify({ at: new Date().toISOString(), target, allowed })}\n`,
    );
    client.on("error", () => client.destroy());
    if (!allowed) return client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const [host = "", port = "443"] = target.split(":");
    const upstream = NodeNet.connect({ host, port: Number(port) }, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });
  return new Promise<NodeHttp.Server>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(socketPath, () => resolve(proxy));
  });
}

const executable = (name: string) =>
  (process.env.PATH ?? "")
    .split(NodePath.delimiter)
    .map((directory) => NodePath.join(directory, name))
    .find((path) => NodeFS.existsSync(path));

const codexVendor = () => {
  const launcher = executable("codex");
  if (launcher === undefined) return undefined;
  const root = NodePath.resolve(NodeFS.realpathSync(launcher), "../../node_modules/@openai");
  if (!NodeFS.existsSync(root)) return undefined;
  const platform = NodeFS.readdirSync(root).find((name) => name.startsWith("codex-linux"));
  if (platform === undefined) return undefined;
  const vendor = NodePath.join(root, platform, "vendor");
  const triple = NodeFS.readdirSync(vendor)[0];
  return triple === undefined ? undefined : NodePath.join(vendor, triple);
};

/** Codex ships bubblewrap, so a machine that can run this eval usually has one already. */
export function bubblewrap() {
  const releases = NodePath.join(NodeOS.homedir(), ".codex/packages/app-server-daemon/releases");
  const bundled = NodeFS.existsSync(releases)
    ? NodeFS.readdirSync(releases).map((name) =>
        NodePath.join(releases, name, "codex-resources/bwrap"),
      )
    : [];
  const found =
    process.env.EVAL_BWRAP ??
    executable("bwrap") ??
    bundled.find((path) => NodeFS.existsSync(path));
  if (found === undefined) throw new Error("Install bubblewrap, or set EVAL_BWRAP to its path.");
  return found;
}

/** Where the agents' home is, inside every sandbox. */
export const AGENTS_HOME = "/home/user";

/**
 * Runs a program on the agents' files, without a network and without logins. They can write hooks,
 * filters and settings that Git and others obey, so nothing may read them on this machine itself.
 */
export function runOnHome(
  home: string,
  command: ReadonlyArray<string>,
  options: {
    readonly env?: Readonly<Record<string, string>>;
    readonly input?: string;
    /** Extra read-only files, as [outside, inside]. */
    readonly mounts?: ReadonlyArray<readonly [string, string]>;
  } = {},
): Buffer {
  const bitwing = executable("bitwing");
  const env = {
    PATH: "/opt/bin:/usr/bin",
    HOME: AGENTS_HOME,
    USER: "user",
    LANG: "C.UTF-8",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    ...options.env,
  };
  const mounts = [
    ["/usr", "/usr"] as const,
    ...(bitwing === undefined ? [] : [[NodeFS.realpathSync(bitwing), "/opt/bin/bitwing"] as const]),
    ...(options.mounts ?? []),
  ];
  return NodeChildProcess.execFileSync(
    bubblewrap(),
    [
      "--die-with-parent",
      "--new-session",
      "--unshare-all",
      "--clearenv",
      ...Object.entries(env).flatMap(([name, value]) => ["--setenv", name, value]),
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--tmpfs",
      "/tmp",
      ...["bin", "lib", "lib64"].flatMap((name) => ["--symlink", `usr/${name}`, `/${name}`]),
      ...mounts.flatMap(([from, to]) => ["--ro-bind", from, to]),
      "--bind",
      home,
      AGENTS_HOME,
      "--chdir",
      AGENTS_HOME,
      ...command,
    ],
    {
      input: options.input ?? "",
      stdio: ["pipe", "pipe", "ignore"],
      maxBuffer: 256 * 1024 * 1024,
      timeout: 60_000,
      killSignal: "SIGKILL",
    },
  );
}

/** A file of the agents, unless it is a link that leads out of their home to one of this machine. */
export function ownFile(home: string, path: string) {
  const full = NodePath.join(home, path);
  if (!NodeFS.existsSync(full)) return undefined;
  const real = NodeFS.realpathSync(full);
  return real.startsWith(`${NodeFS.realpathSync(home)}${NodePath.sep}`) ? real : undefined;
}

export interface Logins {
  readonly claudeToken: string;
  /** Codex's auth.json, without the refresh token. */
  readonly codexAuth: string;
  readonly expiresAt: number;
}

/** This machine's provider logins without what renews them, so a run cannot sign the user out. */
export function readLogins(home = NodeOS.homedir()): Logins {
  const read = (path: string) =>
    JSON.parse(NodeFS.readFileSync(NodePath.join(home, path), "utf8")) as Record<string, any>;
  const claude = read(".claude/.credentials.json").claudeAiOauth;
  const codex = read(".codex/auth.json");
  const claims = JSON.parse(
    Buffer.from(String(codex.tokens.access_token).split(".")[1]!, "base64url").toString(),
  );
  return {
    claudeToken: claude.accessToken,
    codexAuth: JSON.stringify({
      ...codex,
      tokens: { ...codex.tokens, refresh_token: "" },
      last_refresh: new Date().toISOString(),
    }),
    expiresAt: Math.min(claude.expiresAt, claims.exp * 1000),
  };
}

export interface Sandbox {
  readonly origin: string;
  readonly token: string;
  /** The agents' home as this side sees it. */
  readonly home: string;
  readonly probe: (port: number) => Promise<{
    readonly open: boolean;
    readonly processes: ReadonlyArray<{ readonly pid: number; readonly command: string }>;
  }>;
  readonly exited: Promise<number | null>;
  /** Ends the server and starts it again on the same home, as an install does. */
  readonly restart: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export async function startSandbox(options: {
  readonly runDir: string;
  readonly logins: Logins;
  /** Extra read-only files, as [outside, inside]. */
  readonly mounts?: ReadonlyArray<readonly [string, string]>;
}): Promise<Sandbox> {
  const home = NodePath.join(options.runDir, "home");
  const record = NodePath.join(options.runDir, "record");
  // A Unix socket path holds about 100 characters, so the bridge cannot live under a deep run folder.
  const bridge = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave-long-"));
  for (const path of [home, record, NodePath.join(home, ".codex")])
    NodeFS.mkdirSync(path, { recursive: true });

  const claude = executable("claude");
  const codex = codexVendor();
  if (claude === undefined || codex === undefined)
    throw new Error("Install Claude Code and Codex.");
  const bitwing = executable("bitwing");
  const node = NodePath.resolve(NodeFS.realpathSync(process.execPath), "../..");
  const readOnly: ReadonlyArray<readonly [string, string]> = [
    ["/usr", "/usr"],
    ["/etc", "/etc"],
    [node, "/opt/node"],
    [NodeFS.realpathSync(claude), "/opt/bin/claude"],
    [codex, "/opt/codex"],
    ...(bitwing === undefined
      ? []
      : ([[NodeFS.realpathSync(bitwing), "/opt/bin/bitwing"]] as const)),
    [checkout, "/opt/weave"],
    [NodePath.join(import.meta.dirname, "inside.mjs"), "/opt/inside.mjs"],
    ...(options.mounts ?? []),
  ];
  const env = {
    HOME: "/home/user",
    USER: "user",
    LANG: "C.UTF-8",
    PATH: "/opt/bin:/opt/codex/bin:/opt/codex/codex-path:/opt/node/bin:/usr/bin",
    HTTPS_PROXY: "http://127.0.0.1:3128",
    NO_PROXY: "127.0.0.1,localhost",
    CLAUDE_CODE_OAUTH_TOKEN: options.logins.claudeToken,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    BITWING_DB: "/home/user/.bitwing/bitwing.db",
    BITWING_REMOTE: "off",
    WEAVE_TELEMETRY_ENABLED: "false",
  };
  const args = [
    "--die-with-parent",
    "--new-session",
    "--unshare-all",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    ...["bin", "sbin", "lib", "lib64"].flatMap((name) => ["--symlink", `usr/${name}`, `/${name}`]),
    ...readOnly.flatMap(([from, to]) => ["--ro-bind", from, to]),
    // Holds the hidden tests, the script and the scoring.
    "--tmpfs",
    "/opt/weave/evals",
    "--bind",
    home,
    "/home/user",
    "--bind",
    bridge,
    "/bridge",
    // From a pipe into memory, so even a killed run leaves no login on the disk.
    "--perms",
    "0600",
    "--ro-bind-data",
    "3",
    "/home/user/.codex/auth.json",
    "--chdir",
    "/home/user",
    "/opt/node/bin/node",
    "/opt/inside.mjs",
  ];

  const proxy = await openProxy(
    NodePath.join(bridge, "proxy.sock"),
    NodePath.join(record, "proxy.ndjson"),
  );
  // bubblewrap hands its own environment on, so the token never appears in a process's arguments.
  const child = NodeChildProcess.spawn(bubblewrap(), args, {
    env,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  (child.stdio[3] as NodeStream.Writable).end(options.logins.codexAuth);
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const token = NodeCrypto.randomUUID();
  const secrets = [token, options.logins.claudeToken];
  const log = NodePath.join(record, "server.log");
  const waiting = new Map<string, (value: any) => void>();
  const ready = Promise.withResolvers<void>();
  let started = Promise.withResolvers<void>();
  const onLine = (line: string) => {
    if (line.startsWith("@reply ")) {
      const value = JSON.parse(line.slice("@reply ".length));
      if (value.id === "ready") return ready.resolve();
      waiting.get(value.id)?.(value);
      waiting.delete(value.id);
      return;
    }
    if (line.includes("startup phase: complete")) started.resolve();
    NodeFS.appendFileSync(
      log,
      `${secrets.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), line)}\n`,
    );
  };
  for (const input of [child.stdout, child.stderr])
    NodeReadline.createInterface({ input }).on("line", onLine);
  const failed = exited.then((code) => {
    throw new Error(`The sandbox ended with ${code}. See ${log}.`);
  });
  const deadline = new Promise<never>((_resolve, reject) =>
    setTimeout(
      () => reject(new Error(`The server did not start in 60 s. See ${log}.`)),
      60_000,
    ).unref(),
  );
  failed.catch(() => undefined);
  deadline.catch(() => undefined);

  // Outside, the server gets an ordinary loopback port of its own.
  const front = NodeNet.createServer((inbound) => {
    const outbound = NodeNet.connect({ path: NodePath.join(bridge, "server.sock") });
    inbound.pipe(outbound);
    outbound.pipe(inbound);
    inbound.on("error", () => outbound.destroy());
    outbound.on("error", () => inbound.destroy());
  });
  const stop = async () => {
    child.stdin.end();
    const kill = setTimeout(() => child.kill("SIGKILL"), 20_000);
    await exited;
    clearTimeout(kill);
    front.close();
    proxy.closeAllConnections();
    proxy.close();
    NodeFS.rmSync(bridge, { recursive: true, force: true });
  };
  try {
    await Promise.race([ready.promise, failed, deadline]);
    child.stdin.write(`${JSON.stringify({ type: "start", token })}\n`);
    await Promise.race([started.promise, failed, deadline]);
    await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
  } catch (error) {
    await stop();
    throw error;
  }
  const { port } = front.address() as NodeNet.AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    token,
    home,
    exited,
    restart: async () => {
      started = Promise.withResolvers<void>();
      child.stdin.write(`${JSON.stringify({ type: "restart" })}\n`);
      const late = new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error("The server did not come back.")), 120_000).unref(),
      );
      late.catch(() => undefined);
      await Promise.race([started.promise, failed, late]);
    },
    stop,
    probe: (probed) =>
      new Promise((resolve) => {
        const id = NodeCrypto.randomUUID();
        waiting.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ type: "probe", id, port: probed })}\n`);
      }),
  };
}
