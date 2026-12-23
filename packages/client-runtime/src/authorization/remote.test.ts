import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  CLIENT_WIRE_REVISION,
  EnvironmentAuthInvalidError,
  EnvironmentClientOutOfDateError,
} from "@weave/contracts";
import { hashTelemetryId } from "@weave/shared/telemetryId";
import {
  bootstrapRemoteBearerSession,
  issueRemoteWebSocketTicket,
  resolveRemoteWebSocketConnectionUrl,
} from "./remote.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import { CLIENT_WIRE_CAPABILITIES } from "../connection/compatibility.ts";
import * as RpcHttp from "../rpc/http.ts";

const isEnvironmentAuthInvalidError = Schema.is(EnvironmentAuthInvalidError);
const isEnvironmentClientOutOfDateError = Schema.is(EnvironmentClientOutOfDateError);

type FetchCall = readonly [input: RequestInfo | URL, init: RequestInit];

const recordedFetch = (...responses: ReadonlyArray<Response>) => {
  const calls: Array<FetchCall> = [];
  let responseIndex = 0;
  const fetchFn = ((input, init) => {
    calls.push([input, init ?? {}]);
    const response = responses[responseIndex++];
    if (!response) {
      return Promise.reject(new Error("Unexpected fetch call"));
    }
    return Promise.resolve(response);
  }) satisfies typeof fetch;

  return { fetchFn, calls };
};

const provideRemoteHttp = (fetchFn: typeof fetch) =>
  Effect.provide(RpcHttp.layerRemoteHttpClient(fetchFn));

const expectFetchCall = (
  calls: ReadonlyArray<FetchCall>,
  index: number,
  expected: {
    readonly url: string;
    readonly method: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
  },
): void => {
  const call = calls[index - 1];
  expect(call).toBeDefined();
  if (!call) {
    return;
  }

  const [url, init] = call;
  expect(String(url)).toBe(expected.url);
  expect(init).toEqual(
    expect.objectContaining({
      method: expected.method,
    }),
  );
  expect(init.headers).toEqual(expect.objectContaining(expected.headers ?? {}));

  if ("body" in expected) {
    const body = init.body;
    if (typeof body === "string") {
      expect(body).toBe(expected.body);
    } else if (body instanceof Uint8Array) {
      expect(new TextDecoder().decode(body)).toBe(expected.body);
    } else {
      throw new Error("Expected fetch request body");
    }
  }
};

describe("remote environment authorization", () => {
  it.effect("allows a client to explicitly narrow a pairing grant", () =>
    Effect.gen(function* () {
      const fetch = recordedFetch(
        Response.json(
          {
            access_token: "read-only-token",
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "orchestration:read",
          },
          { status: 200 },
        ),
      );

      yield* bootstrapRemoteBearerSession({
        httpBaseUrl: "https://remote.example.com/",
        credential: "pairing-token",
        scopes: ["orchestration:read"],
      }).pipe(provideRemoteHttp(fetch.fetchFn));

      expectFetchCall(fetch.calls, 1, {
        url: "https://remote.example.com/oauth/token",
        method: "POST",
        body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Atoken-exchange&subject_token=pairing-token&subject_token_type=urn%3Aweave%3Aparams%3Aoauth%3Atoken-type%3Aenvironment-bootstrap&requested_token_type=urn%3Aietf%3Aparams%3Aoauth%3Atoken-type%3Aaccess_token&scope=orchestration%3Aread",
      });
      // The code must not follow a redirect to another address.
      expect(fetch.calls[0]?.[1].redirect).toBe("error");
    }),
  );

  it.effect("declares its capabilities and revives declared typed errors from auth failures", () =>
    Effect.gen(function* () {
      const fetch = recordedFetch(
        Response.json(
          {
            _tag: "EnvironmentAuthInvalidError",
            code: "auth_invalid",
            reason: "expired_credential",
            traceId: "trace-auth-test",
          },
          { status: 401 },
        ),
      );

      const error = yield* issueRemoteWebSocketTicket({
        httpBaseUrl: "https://remote.example.com/",
        bearerToken: "expired-token",
      }).pipe(provideRemoteHttp(fetch.fetchFn), Effect.flip);

      // The server names an expired session only to clients that declare they can decode it.
      expect(
        new URL(String(fetch.calls[0]?.[0])).searchParams.get("clientCapabilities")?.split(","),
      ).toContain("expiredCredentialReason");
      expect(isEnvironmentAuthInvalidError(error)).toBe(true);
      if (isEnvironmentAuthInvalidError(error)) {
        expect(error.reason).toBe("expired_credential");
        expect(error.traceId).toBe("trace-auth-test");
      }
    }),
  );

  it.effect("declares its wire revision and revives the host's out-of-date refusal", () =>
    Effect.gen(function* () {
      const fetch = recordedFetch(
        Response.json(
          {
            _tag: "EnvironmentClientOutOfDateError",
            code: "client_out_of_date",
            minimumClientWireRevision: CLIENT_WIRE_REVISION + 1,
            traceId: "trace-revision-test",
          },
          { status: 426 },
        ),
      );

      const error = yield* issueRemoteWebSocketTicket({
        httpBaseUrl: "https://remote.example.com/",
        bearerToken: "bearer-token",
        use: "rpc",
      }).pipe(provideRemoteHttp(fetch.fetchFn), Effect.flip);

      expect(new URL(String(fetch.calls[0]?.[0])).searchParams.get("clientWireRevision")).toBe(
        String(CLIENT_WIRE_REVISION),
      );
      expect(isEnvironmentClientOutOfDateError(error)).toBe(true);
    }),
  );

  it.effect("mints a websocket url that targets the rpc route with a short-lived ticket", () =>
    Effect.gen(function* () {
      const fetch = recordedFetch(
        Response.json(
          {
            ticket: "ws-ticket",
            expiresAt: "2026-05-01T12:05:00.000Z",
          },
          { status: 200 },
        ),
      );

      const url = yield* resolveRemoteWebSocketConnectionUrl({
        wsBaseUrl: "wss://remote.example.com/",
        httpBaseUrl: "https://remote.example.com/",
        bearerToken: "bearer-token",
        clientMetadata: {
          surface: "mobile",
          appVersion: "1.2.3",
          deviceType: "mobile",
          os: "Android",
          osMajorVersion: 15,
          deviceModel: "Pixel 9",
        },
        connectionMethod: "direct",
      }).pipe(provideRemoteHttp(fetch.fetchFn));

      expect(url).toBe(
        "wss://remote.example.com/ws?wsTicket=ws-ticket&clientSurface=mobile&clientAppVersion=1.2.3&clientDeviceType=phone&clientOs=Android&clientOsMajorVersion=15&clientDeviceModel=Pixel+9&connectionMethod=direct",
      );
    }),
  );

  it.effect("falls back to the bare ticket path on a server without the audience route", () =>
    Effect.gen(function* () {
      const fetch = recordedFetch(
        Response.json({ message: "Not Found" }, { status: 404 }),
        Response.json({ ticket: "old-ticket", expiresAt: "2026-05-01T12:05:00.000Z" }),
      );

      const url = yield* resolveRemoteWebSocketConnectionUrl({
        wsBaseUrl: "wss://remote.example.com/",
        httpBaseUrl: "https://remote.example.com/",
        bearerToken: "bearer-token",
      }).pipe(provideRemoteHttp(fetch.fetchFn));

      expect(fetch.calls.map(([target]) => new URL(String(target)).pathname)).toEqual([
        "/api/auth/websocket-ticket/rpc",
        "/api/auth/websocket-ticket",
      ]);
      expectFetchCall(fetch.calls, 2, {
        url: `https://remote.example.com/api/auth/websocket-ticket?clientCapabilities=${encodeURIComponent(CLIENT_WIRE_CAPABILITIES)}&clientWireRevision=${CLIENT_WIRE_REVISION}`,
        method: "POST",
        headers: { authorization: "Bearer bearer-token" },
      });
      expect(new URL(url).searchParams.get("wsTicket")).toBe("old-ticket");
    }),
  );

  it.effect("names this device by hash only", () =>
    Effect.gen(function* () {
      const fetch = recordedFetch(
        Response.json({ ticket: "ws-ticket", expiresAt: "2026-05-01T12:05:00.000Z" }),
      );

      const url = new URL(
        yield* resolveRemoteWebSocketConnectionUrl({
          wsBaseUrl: "wss://remote.example.com/",
          httpBaseUrl: "https://remote.example.com/",
          bearerToken: "bearer-token",
        }).pipe(
          provideRemoteHttp(fetch.fetchFn),
          Effect.provideService(ClientCapabilities.AnalyticsDevice, {
            id: Effect.succeedSome("device-1"),
          }),
        ),
      );

      expect(url.searchParams.get("clientDevice")).toBe(hashTelemetryId("device-1"));
      expect(url.toString()).not.toContain("device-1");
    }),
  );
});
