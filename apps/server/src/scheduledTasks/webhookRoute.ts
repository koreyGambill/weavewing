import { EnvironmentHttpApi } from "@weave/contracts";
import * as ByteSize from "effect/ByteSize";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as Metrics from "../observability/Metrics.ts";
import * as ServerConfig from "../config.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

export const WEBHOOK_MAX_BODY_BYTES = 1024 * 1024;

// Callers can read the outcome without parsing the body.
const WEBHOOK_OUTCOME_HEADER = "x-weave-hook-outcome";

const json = (
  status: number,
  body: Record<string, string>,
  outcome: string,
  headers?: Record<string, string>,
) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { ...headers, [WEBHOOK_OUTCOME_HEADER]: outcome },
  });

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "webhooks",
  Effect.fnUntraced(function* (handlers) {
    const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    const respond = (
      result: ScheduledTaskService.WebhookTriggerResult | { readonly _tag: "error" },
    ) => {
      switch (result._tag) {
        case "accepted":
          return json(202, { deliveryId: result.deliveryId }, result.outcome);
        case "not_found":
          return json(404, { error: "hook_not_found" }, "not_found");
        case "rejected_signature":
          return json(401, { error: "invalid_signature" }, "rejected_signature");
        case "disabled":
          return json(409, { error: "hook_disabled" }, "disabled");
        case "blocked_by_policy":
          return json(403, { error: "blocked_by_policy" }, "blocked_by_policy");
        case "rate_limited":
          return json(429, { error: result.outcome }, result.outcome);
        case "error":
          return json(500, { error: "internal_error" }, "error");
      }
    };
    const failed = (hookId: string) => (cause: Cause.Cause<unknown>) =>
      Effect.logWarning("Webhook delivery failed").pipe(
        Effect.annotateLogs({ hookId }),
        Effect.andThen(Effect.logDebug("Webhook delivery failure cause", { cause })),
        Effect.as({ _tag: "error" as const }),
      );
    /**
     * The endpoint is raw so the signature is checked over the exact body
     * bytes; the service checks the token and signature.
     */
    const handler = Effect.fnUntraced(function* ({
      params,
      request,
    }: {
      readonly params: { readonly hookId: string; readonly token: string };
      readonly request: HttpServerRequest.HttpServerRequest;
    }) {
      // The router answers HEAD with the GET route; link checkers probe with HEAD.
      if (request.method === "HEAD") {
        return json(405, { error: "method_not_allowed" }, "method_not_allowed", {
          allow: "GET, POST, PUT, PATCH",
        });
      }
      // Only a URL that names a live hook and its token earns the larger body budget; any other
      // is answered before a byte of its body is read.
      const admission = yield* scheduledTasks
        .admitWebhook({ hookId: params.hookId, token: params.token })
        .pipe(Effect.catchCause(failed(params.hookId)));
      if (admission._tag !== "admitted") return respond(admission);
      const contentLength = Number(request.headers["content-length"] ?? "0");
      if (!Number.isFinite(contentLength) || contentLength > WEBHOOK_MAX_BODY_BYTES) {
        return json(413, { error: "body_too_large" }, "body_too_large");
      }
      // Chunked requests carry no content-length, so the reader itself is capped.
      const body = yield* request.arrayBuffer.pipe(
        Effect.map((buffer) => new Uint8Array(buffer)),
        Effect.provideService(
          HttpIncomingMessage.MaxBodySize,
          ByteSize.bytes(WEBHOOK_MAX_BODY_BYTES),
        ),
        Effect.option,
      );
      const tooLarge = (error: string) =>
        Metrics.increment(Metrics.webhookDeliveriesTotal, { outcome: "body_too_large" }).pipe(
          Effect.as(json(413, { error }, "body_too_large")),
        );
      if (Option.isNone(body)) return yield* tooLarge("body_too_large_or_unreadable");
      if (body.value.byteLength > WEBHOOK_MAX_BODY_BYTES) {
        return yield* tooLarge("body_too_large");
      }

      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === "string") headers[name.toLowerCase()] = value;
      }
      const queryIndex = request.url.indexOf("?");
      const result = yield* scheduledTasks
        .triggerWebhook({
          hookId: params.hookId,
          token: params.token,
          method: request.method,
          path: `${ScheduledTaskService.WEBHOOK_ROUTE_PREFIX}/${encodeURIComponent(params.hookId)}`,
          query: queryIndex === -1 ? "" : request.url.slice(queryIndex + 1),
          headers,
          body: body.value,
          bodyText: new TextDecoder().decode(body.value),
        })
        .pipe(Effect.catchCause(failed(params.hookId)));
      return respond(result);
    });
    const handleWithoutCredential = (input: Parameters<typeof handler>[0]) =>
      handler(input).pipe(
        Effect.tap((response) =>
          Option.exists(config, (value) => value.logWebSocketEvents)
            ? Effect.logInfo("Sent webhook response").pipe(
                Effect.annotateLogs({
                  hookId: input.params.hookId,
                  "http.method": input.request.method,
                  "http.status": response.status,
                }),
              )
            : Effect.void,
        ),
        HttpMiddleware.withLoggerDisabled,
      );
    return handlers
      .handleRaw("webhookPost", handleWithoutCredential)
      .handleRaw("webhookPut", handleWithoutCredential)
      .handleRaw("webhookPatch", handleWithoutCredential)
      .handleRaw("webhookGet", handleWithoutCredential);
  }),
);
