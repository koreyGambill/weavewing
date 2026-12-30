import * as Option from "effect/Option";
import { HttpServerRequest } from "effect/http";

/**
 * `HttpServerRequest.toURL` that honors `X-Forwarded-Proto: https`. Effect 4.1
 * stopped reading it, but TLS-terminating proxies in front of the server
 * (Tailscale Serve, tunnels) rely on it for OAuth, DPoP and pairing URLs.
 */
export const requestUrl = (request: HttpServerRequest.HttpServerRequest): Option.Option<URL> =>
  HttpServerRequest.toURL(
    request.headers["x-forwarded-proto"] === "https" && request.protocol !== "https"
      ? request.modify({ protocol: "https" })
      : request,
  );

/**
 * The path and query exactly as the client sent them. `originalUrl` puts the `Host` header in front,
 * which is the client's own text.
 */
export const rawRequestTarget = (request: HttpServerRequest.HttpServerRequest): string => {
  const { url } = request.source as { readonly url?: string };
  const sent = url ?? request.url;
  return sent.startsWith("/") ? sent : sent.replace(/^[a-z][a-z\d+.-]*:\/\/[^/?]*/i, "");
};
