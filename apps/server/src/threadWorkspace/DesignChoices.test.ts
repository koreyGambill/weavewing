import { expect, it } from "@effect/vitest";
import { ThreadId, ThreadWorkspaceError } from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as DesignChoices from "./DesignChoices.ts";
import { ThreadWorkspace, type DesignAskWrite } from "./ThreadWorkspace.ts";

const threadId = ThreadId.make("thread-design");

const harness = (
  failures: {
    readonly store?: string;
    readonly write?: boolean;
    /** The write holds here after it stored the group, as a commit still returning. */
    readonly written?: Deferred.Deferred<void>;
    readonly release?: Deferred.Deferred<void>;
  } = {},
) => {
  const stored: Array<string> = [];
  const discarded: Array<string> = [];
  const writes: Array<DesignAskWrite> = [];
  const layer = DesignChoices.layer.pipe(
    Layer.provide(
      Layer.mock(HtmlRender.HtmlRender)({
        store: ({ html }) =>
          failures.store !== undefined && html.includes(failures.store)
            ? Effect.fail(new HtmlRender.HtmlRenderViewportHeightError({ found: "100vh" }))
            : Effect.sync(() => {
                stored.push(html);
                return `thread-design-page${stored.length}`;
              }),
        discard: (ids) => Effect.sync(() => discarded.push(...ids)),
      }),
    ),
    Layer.provide(
      Layer.mock(ThreadWorkspace)({
        designAsk: (input) =>
          Effect.gen(function* () {
            writes.push(input);
            if (failures.write === true)
              return yield* new ThreadWorkspaceError({ code: "storage", message: "Disk full." });
            if (failures.written !== undefined && failures.release !== undefined) {
              yield* Deferred.succeed(failures.written, undefined);
              yield* Deferred.await(failures.release);
            }
            return { workspace: undefined as never, groupId: "G1", questionIds: ["Q1", "Q2"] };
          }),
      }),
    ),
  );
  return { stored, discarded, writes, layer };
};

const input = {
  threadId,
  title: "Settings layout",
  summary: "How the settings page groups its sections.",
  css: ".card{padding:8px}",
  localImages: false,
  choices: [
    {
      prompt: "How should sections sit?",
      options: [
        { id: "tabs", title: "Tabs", what: "One at a time.", mock: "<p>Tabs</p>" },
        { id: "scroll", title: "One scroll", what: "All on one page." },
      ],
    },
    {
      prompt: "Where does search go?",
      options: [
        { id: "top", title: "Top", what: "Above the sections.", mock: "<p>Top</p>" },
        { id: "side", title: "Side", what: "Beside them.", mock: "<p>Side</p>" },
      ],
    },
  ],
};

it.effect("publishes each mock with the shared stylesheet and stores the group with them", () => {
  const h = harness();
  return Effect.gen(function* () {
    const designChoices = yield* DesignChoices.DesignChoices;
    expect(yield* designChoices.ask(input)).toEqual({
      groupId: "G1",
      questionIds: ["Q1", "Q2"],
      mockAttachmentIds: ["thread-design-page1", "thread-design-page2", "thread-design-page3"],
    });
    expect(h.stored).toHaveLength(3);
    for (const page of h.stored) {
      expect(page).toMatch(/^<!doctype html>.*<style>\.card\{padding:8px\}<\/style><\/head><body>/);
    }
    expect(h.stored[2]).toContain("<body><p>Side</p></body>");
    expect(h.writes).toEqual([
      {
        threadId,
        title: input.title,
        summary: input.summary,
        choices: [
          {
            prompt: "How should sections sit?",
            options: [
              {
                id: "tabs",
                title: "Tabs",
                what: "One at a time.",
                mockAttachmentId: "thread-design-page1",
              },
              { id: "scroll", title: "One scroll", what: "All on one page." },
            ],
          },
          {
            prompt: "Where does search go?",
            options: [
              {
                id: "top",
                title: "Top",
                what: "Above the sections.",
                mockAttachmentId: "thread-design-page2",
              },
              {
                id: "side",
                title: "Side",
                what: "Beside them.",
                mockAttachmentId: "thread-design-page3",
              },
            ],
          },
        ],
      },
    ]);
    expect(h.discarded).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("discards the mocks it published when the group is not stored", () => {
  const h = harness({ write: true });
  return Effect.gen(function* () {
    const designChoices = yield* DesignChoices.DesignChoices;
    const error = yield* designChoices.ask(input).pipe(Effect.flip);
    expect(error._tag).toBe("ThreadWorkspaceError");
    expect(h.discarded).toEqual([
      "thread-design-page1",
      "thread-design-page2",
      "thread-design-page3",
    ]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("discards earlier mocks and stores nothing when a later mock is refused", () => {
  const h = harness({ store: "<p>Side</p>" });
  return Effect.gen(function* () {
    const designChoices = yield* DesignChoices.DesignChoices;
    const error = yield* designChoices.ask(input).pipe(Effect.flip);
    expect(error._tag).toBe("HtmlRenderViewportHeightError");
    expect(h.discarded).toEqual(["thread-design-page1", "thread-design-page2"]);
    expect(h.writes).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("refuses inconsistent options before it publishes any mock", () => {
  const h = harness();
  return Effect.gen(function* () {
    const designChoices = yield* DesignChoices.DesignChoices;
    const twice = {
      ...input,
      choices: [
        input.choices[0]!,
        {
          prompt: "Which one?",
          options: [
            { id: "a", title: "A", what: "First.", mock: "<p>A</p>" },
            { id: "a", title: "A again", what: "Second.", mock: "<p>A again</p>" },
          ],
        },
      ],
    };
    const error = yield* designChoices.ask(twice).pipe(Effect.flip);
    expect(error.message).toContain("must be unique");
    expect([h.stored, h.writes, h.discarded]).toEqual([[], [], []]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("keeps the mocks of a stored group when interrupted as the write returns", () =>
  Effect.gen(function* () {
    const written = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const h = harness({ written, release });
    yield* Effect.gen(function* () {
      const designChoices = yield* DesignChoices.DesignChoices;
      const asking = yield* designChoices.ask(input).pipe(Effect.forkChild);
      yield* Deferred.await(written);
      const interrupting = yield* Fiber.interrupt(asking).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(interrupting);
      expect(h.writes).toHaveLength(1);
      expect(h.discarded).toEqual([]);
    }).pipe(Effect.provide(h.layer));
  }),
);
