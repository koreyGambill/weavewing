import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Guide from "../../../guide/Guide.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as GuideHandlers from "./handlers.ts";
import { GuideToolkit } from "./tools.ts";

const call = (topic?: string) =>
  Effect.gen(function* () {
    const toolkit = yield* GuideToolkit;
    return yield* toolkit.handle("guide", topic === undefined ? {} : { topic }).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(GuideHandlers.layer).pipe(Layer.provideMerge(Guide.layer)),
    ),
  );

it.effect("lists every topic with its one-line summary when no topic is given", () =>
  Effect.gen(function* () {
    const result = yield* call();
    expect(result).toEqual({
      guide: expect.stringContaining("- `pages`: "),
    });
    expect(JSON.stringify(result)).toContain("- `design-choices`: ");
  }),
);

it.effect("returns a topic's Markdown, ignoring case and surrounding space", () =>
  Effect.gen(function* () {
    expect(yield* call(" Pages ")).toEqual({
      guide: expect.stringMatching(/^# Inline pages\n[\s\S]*Paste this into your message/),
    });
    expect(yield* call("design-choices")).toEqual({
      guide: expect.stringMatching(/^# Design choices\n[\s\S]*design_ask/),
    });
  }),
);

it.effect("answers an unknown topic with an invalid request that lists the topics", () =>
  Effect.gen(function* () {
    expect(yield* call("charts")).toMatchObject({
      _tag: "OrchestratorMcpFailure",
      code: "invalid_request",
      message: expect.stringMatching(
        /^There is no guide topic "charts"\. Topics:\n- `pages`: .+\n- `design-choices`: /,
      ),
    });
  }),
);
