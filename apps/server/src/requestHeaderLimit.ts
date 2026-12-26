// This guard runs on the raw Node HTTP server, which refuses these requests before Effect sees them.
// @effect-diagnostics nodeBuiltinImport:off
import type * as NodeHttp from "node:http";
import type * as NodeStream from "node:stream";

import { renderPage } from "./auth/mcpOAuthHtml.ts";

/**
 * Servers on one computer share the browser's cookies across ports, and each keeps a sign-in of
 * about 670 bytes there. Node's default of 16 KB refuses the 24th. Browsers keep at most 180
 * cookies for an address, which is about 120 KB of sign-ins.
 */
const MAX_REQUEST_HEADER_BYTES = 128 * 1024;

const TOO_LARGE_PAGE = renderPage(
  "Too many cookies",
  `<h1>Your browser sends too many cookies</h1>
    <p>Apps on the same computer share one set of cookies, and this set has grown too large for Weavewing to read.</p>
    <p>Delete the cookies for this address in your browser’s settings, then open Weavewing again. This signs you out of every app at this address, so you need a new pairing link for each Weavewing server.</p>
    <p>To keep your cookies, open <strong>127.0.0.1</strong> instead of <strong>localhost</strong>, or the other way round, and pair there.</p>`,
);

const response = (status: string, headers = "", body = "") =>
  `HTTP/1.1 ${status}\r\nConnection: close\r\n${headers}Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;

/** The answers Node gives when nobody listens for `clientError`, with a page for large headers. */
function answerTo(code: string | undefined): string {
  switch (code) {
    case "HPE_HEADER_OVERFLOW":
      return response(
        "431 Request Header Fields Too Large",
        "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\n",
        TOO_LARGE_PAGE,
      );
    case "HPE_CHUNK_EXTENSIONS_OVERFLOW":
      return response("413 Payload Too Large");
    case "ERR_HTTP_REQUEST_TIMEOUT":
      return response("408 Request Timeout");
    default:
      return response("400 Bad Request");
  }
}

export function acceptSharedCookies<T extends NodeHttp.Server>(server: T): T {
  // Node reads it for every new connection.
  Object.assign(server, { maxHeaderSize: MAX_REQUEST_HEADER_BYTES });
  server.on("clientError", (error: NodeJS.ErrnoException, socket: NodeStream.Duplex) => {
    const current = (socket as { _httpMessage?: NodeHttp.ServerResponse | null })._httpMessage;
    // A response that has begun cannot be replaced by another one.
    if (!socket.writable || current?.headersSent) {
      socket.destroy(error);
      return;
    }
    socket.end(answerTo(error.code), () => socket.destroy());
  });
  return server;
}
