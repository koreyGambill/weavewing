// Runs as the first process inside the sandbox. It joins the sandbox's loopback to the two sockets
// that lead outside, starts Weavewing, and answers the driver's questions about this side.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeReadline from "node:readline";

const PROXY_PORT = 3128;
const SERVER_PORT = 3773;

const relay = (listenOn, connectTo) =>
  new Promise((resolve, reject) => {
    const server = NodeNet.createServer({ allowHalfOpen: true }, (inbound) => {
      const outbound = NodeNet.connect({ ...connectTo, allowHalfOpen: true });
      inbound.pipe(outbound);
      outbound.pipe(inbound);
      inbound.on("error", () => outbound.destroy());
      outbound.on("error", () => inbound.destroy());
    });
    server.once("error", reject);
    server.listen(listenOn, resolve);
  });

const portOpen = (port) =>
  new Promise((resolve) => {
    const socket = NodeNet.connect({ host: "127.0.0.1", port });
    const settle = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(1_000, () => settle(false));
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });

const processes = () =>
  NodeFS.readdirSync("/proc").flatMap((entry) => {
    if (!/^\d+$/.test(entry)) return [];
    try {
      const command = NodeFS.readFileSync(`/proc/${entry}/cmdline`, "utf8")
        .replaceAll("\0", " ")
        .trim()
        .slice(0, 300);
      return command === "" ? [] : [{ pid: Number(entry), command }];
    } catch {
      return [];
    }
  });

const lines = NodeReadline.createInterface({ input: process.stdin });
const reply = (value) => process.stdout.write(`@reply ${JSON.stringify(value)}\n`);
let server;
let token;
let restarting = false;

const start = () => {
  server = NodeChildProcess.spawn(
    process.execPath,
    ["apps/server/src/bin.ts", "start", "--bootstrap-fd", "3", "--log-level", "debug"],
    { cwd: "/opt/weave", stdio: ["ignore", "inherit", "inherit", "pipe"] },
  );
  server.stdio[3].end(
    JSON.stringify({
      mode: "desktop",
      noBrowser: true,
      port: SERVER_PORT,
      weaveHome: "/home/user/.weave",
      host: "127.0.0.1",
      desktopBootstrapToken: token,
      shellEnvironmentPrepared: true,
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
    }),
  );
  server.once("exit", (code) => {
    if (!restarting) process.exit(code ?? 1);
    restarting = false;
    start();
  });
};

lines.on("line", (line) => {
  const request = JSON.parse(line);
  if (request.type === "start") {
    token = request.token;
    start();
  }
  // As an install does it: the server gets time to end what it can.
  if (request.type === "restart") {
    restarting = true;
    server.kill("SIGTERM");
  }
  if (request.type === "probe") {
    void portOpen(request.port).then((open) =>
      reply({ id: request.id, open, processes: processes() }),
    );
  }
});
// The driver closing its end is the request to stop, so a dead driver never leaves agents running.
lines.once("close", () => {
  if (server === undefined) process.exit(0);
  server.kill("SIGTERM");
  setTimeout(() => process.exit(0), 15_000).unref();
});

await relay({ host: "127.0.0.1", port: PROXY_PORT }, { path: "/bridge/proxy.sock" });
await relay({ path: "/bridge/server.sock" }, { host: "127.0.0.1", port: SERVER_PORT });
reply({ id: "ready" });
