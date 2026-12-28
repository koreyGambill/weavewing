import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  HttpIncomingMessage,
  HttpMethod,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { renderPage } from "../auth/mcpOAuthHtml.ts";
import { requestUrl } from "../requestUrl.ts";
import * as McpServerSignIn from "./McpServerSignIn.ts";

/** MCP requests are small JSON-RPC messages. */
const PROXY_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const page = (title: string, message: string, status: number) =>
  HttpServerResponse.text(
    renderPage(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`),
    {
      status,
      contentType: "text/html; charset=utf-8",
      headers: { "cache-control": "no-store" },
    },
  );

// The request span already covers these handlers.
const callback = Effect.gen(function* () {
  const signIn = yield* McpServerSignIn.McpServerSignIn;
  const url = requestUrl(yield* HttpServerRequest.HttpServerRequest);
  const state = Option.getOrUndefined(url)?.searchParams.get("state");
  const code = Option.getOrUndefined(url)?.searchParams.get("code");
  if (!state || !code) {
    return page(
      "Sign-in did not finish",
      "The server did not approve the sign-in. Close this page and start it again from Settings.",
      400,
    );
  }
  return yield* signIn.complete({ state, code }).pipe(
    Effect.map((server) =>
      page(
        "Signed in",
        `Weavewing can now use ${server.name} for every agent. You can close this page.`,
        200,
      ),
    ),
    Effect.catch((error) =>
      Effect.logWarning("MCP server sign-in did not complete", { reason: error.reason }).pipe(
        Effect.as(page("Sign-in did not finish", error.message, 400)),
      ),
    ),
  );
});

const proxy = Effect.gen(function* () {
  const signIn = yield* McpServerSignIn.McpServerSignIn;
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  const key = Option.getOrUndefined(url)?.pathname.slice(
    McpServerSignIn.MCP_SIGN_IN_PROXY_PREFIX.length + 1,
  );
  if (!key || key.includes("/")) return HttpServerResponse.text("Not Found", { status: 404 });
  const method = request.method.toUpperCase();
  if (!HttpMethod.isHttpMethod(method)) {
    return HttpServerResponse.text("Method Not Allowed", { status: 405 });
  }
  // Checked before the body is read, so only an agent's own session can make the server hold one.
  if (!(yield* signIn.accepts(request.headers["authorization"]))) {
    return HttpServerResponse.text("Unauthorized", { status: 401 });
  }
  const body =
    method === "GET" || method === "HEAD" || method === "DELETE"
      ? Option.some<Uint8Array | undefined>(undefined)
      : yield* request.arrayBuffer.pipe(
          Effect.provideService(
            HttpIncomingMessage.MaxBodySize,
            ByteSize.bytes(PROXY_BODY_LIMIT_BYTES),
          ),
          Effect.map((buffer) => new Uint8Array(buffer)),
          Effect.option,
        );
  if (Option.isNone(body)) return HttpServerResponse.text("Bad Request", { status: 400 });
  const forwarded = yield* signIn
    .forward({
      key,
      authorization: request.headers["authorization"],
      method,
      headers: request.headers,
      body: body.value,
    })
    .pipe(Effect.result);
  if (forwarded._tag === "Failure") {
    yield* Effect.logWarning("MCP server request could not be sent on", {
      reason: forwarded.failure.reason,
    });
    return forwarded.failure.reason === "rejected"
      ? HttpServerResponse.text("Sign in to this server again in Weavewing Settings.", {
          status: 401,
        })
      : HttpServerResponse.text("Could not reach the MCP server.", { status: 502 });
  }
  if (Option.isNone(forwarded.success)) {
    return HttpServerResponse.text("Unauthorized", { status: 401 });
  }
  const response = forwarded.success.value;
  const headers: Record<string, string> = {};
  for (const name of ["content-type", "mcp-session-id", "mcp-protocol-version"]) {
    const value = response.headers[name];
    if (value !== undefined) headers[name] = value;
  }
  // Event streams must reach the agent as they arrive.
  headers["cache-control"] = "no-store, no-transform";
  return HttpServerResponse.stream(response.stream, {
    status: response.status,
    headers,
    ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
  });
});

export const layer = Layer.mergeAll(
  HttpRouter.add("GET", McpServerSignIn.MCP_SIGN_IN_CALLBACK_PATH, callback),
  HttpRouter.add("*", `${McpServerSignIn.MCP_SIGN_IN_PROXY_PREFIX}/*`, proxy),
);
