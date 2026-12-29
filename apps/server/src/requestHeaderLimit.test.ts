// Exercise the raw Node HTTP boundary, where oversized requests are refused.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { expect, it } from "@effect/vitest";
import { onTestFinished } from "vite-plus/test";

import { acceptSharedCookies } from "./requestHeaderLimit.ts";

/** As a browser sends it for `count` servers on one computer. */
const cookiesOfServers = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `weave_session_${40_000 + index}_0123456789ab=${"x".repeat(634)}`,
  ).join("; ");

async function listen(): Promise<number> {
  const server = acceptSharedCookies(
    NodeHttp.createServer((_request, response) => response.end("the app")),
  );
  onTestFinished(() => void server.close());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as NodeNet.AddressInfo).port;
}

function get(port: number, cookie: string) {
  return new Promise<{ status: number | undefined; type: string | undefined; body: string }>(
    (resolve, reject) => {
      const request = NodeHttp.get(
        { host: "127.0.0.1", port, agent: false, headers: { cookie } },
        (response) => {
          let body = "";
          response.on("data", (chunk) => (body += chunk));
          response.on("error", reject);
          response.on("end", () =>
            resolve({ status: response.statusCode, type: response.headers["content-type"], body }),
          );
        },
      );
      request.on("error", reject);
    },
  );
}

it("opens with the sign-ins of as many servers as a browser keeps for one address", async () => {
  const port = await listen();
  expect(await get(port, cookiesOfServers(24))).toMatchObject({ status: 200, body: "the app" });
  expect(await get(port, cookiesOfServers(180))).toMatchObject({ status: 200, body: "the app" });
});

it("explains a request that is still too large, and stays open for others", async () => {
  const port = await listen();
  const refused = await get(port, cookiesOfServers(400));
  expect(refused).toMatchObject({ status: 431, type: "text/html; charset=utf-8" });
  expect(refused.body).toContain("Delete the cookies for this address");
  expect(refused.body).not.toContain("weave_session");
  expect(await get(port, "a=b")).toMatchObject({ status: 200 });
});

it("still answers a request that is not HTTP with 400", async () => {
  const port = await listen();
  const answer = await new Promise<string>((resolve, reject) => {
    const socket = NodeNet.connect(port, "127.0.0.1", () => socket.write("nonsense\r\n\r\n"));
    socket.on("data", (data) => resolve(String(data)));
    socket.on("error", reject);
  });
  expect(answer).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/);
});
