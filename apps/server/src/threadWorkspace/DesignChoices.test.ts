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
    /** The write holds here after it stored the questions, as a commit still returning. */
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
            return { workspace: undefined as never, questionIds: ["Q1", "Q2"] };
          }),
      }),
    ),
  );
  return { stored, discarded, writes, layer };
};

const input = {
  threadId,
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

it.effect(
  "publishes each mock with the shared stylesheet and stores the questions with them",
  () => {
    const h = harness();
    return Effect.gen(function* () {
      const designChoices = yield* DesignChoices.DesignChoices;
      expect(yield* designChoices.ask(input)).toEqual({
        questionIds: ["Q1", "Q2"],
        mockAttachmentIds: ["thread-design-page1", "thread-design-page2", "thread-design-page3"],
      });
      expect(h.stored).toHaveLength(3);
      for (const page of h.stored) {
        expect(page).toMatch(
          /^<!doctype html>.*<style>\.card\{padding:8px\}<\/style><\/head><body>/,
        );
      }
      expect(h.stored[2]).toContain("<body><p>Side</p></body>");
      expect(h.writes).toEqual([
        {
          threadId,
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
  },
);

it.effect("discards the mocks it published when the questions are not stored", () => {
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

const icons = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `icon${index}`,
    title: `Icon ${index}`,
    mock: `<circle r="${index}"/>`,
  }));
const svgTemplate = '<svg viewBox="0 0 24 24">{{mock}}</svg>';

it.effect.each([
  {
    refused: "options with the same id",
    options: [
      { id: "a", title: "A", what: "First.", mock: "<p>A</p>" },
      { id: "a", title: "A again", what: "Second.", mock: "<p>A again</p>" },
    ],
    message: "must be unique",
  },
  {
    refused: "more than six tiles outside a grid",
    options: icons(7),
    message: "takes at most 6",
  },
  {
    refused: "a template outside a grid",
    template: svgTemplate,
    options: icons(2),
    message: "only a grid question uses",
  },
  {
    refused: "a grid option with a cost",
    grid: true,
    template: svgTemplate,
    options: [...icons(1), { ...icons(2)[1]!, cost: "A day." }],
    message: "has cost, why or marks",
  },
  {
    refused: "a grid template without its slot",
    grid: true,
    template: "<svg></svg>",
    options: icons(2),
    message: "must contain {{mock}}",
  },
  {
    refused: "a grid mock that is not SVG",
    grid: true,
    options: [
      { id: "a", title: "A", mock: "<p>A</p>" },
      { id: "b", title: "B", mock: "<svg></svg>" },
    ],
    message: "must be an <svg>",
  },
  {
    refused: "more than 200 options in a grid",
    grid: true,
    template: svgTemplate,
    options: icons(201),
    message: "takes at most 200",
  },
  {
    refused: "a grid option without a mock",
    grid: true,
    template: svgTemplate,
    options: [icons(1)[0]!, { id: "blank", title: "Blank" }],
    message: "needs a mock",
  },
  {
    refused: "a grid template over its size limit",
    grid: true,
    template: `<svg viewBox="0 0 24 24">${" ".repeat(4_000)}{{mock}}</svg>`,
    options: icons(2),
    message: "is over 4000 characters",
  },
  {
    refused: "a grid mock over its size limit",
    grid: true,
    options: [
      { id: "big", title: "Big", mock: `<svg>${"x".repeat(2_000)}</svg>` },
      { id: "small", title: "Small", mock: "<svg></svg>" },
    ],
    message: "is over 2000 characters",
  },
  {
    refused: "grid mocks over their total size",
    grid: true,
    options: Array.from({ length: 60 }, (_, index) => ({
      id: `big${index}`,
      title: `Big ${index}`,
      mock: `<svg>${"x".repeat(1_900)}</svg>`,
    })),
    message: "total over 100000 characters",
  },
])("refuses $refused before it publishes any mock", ({ refused: _, message, ...choice }) => {
  const h = harness();
  return Effect.gen(function* () {
    const designChoices = yield* DesignChoices.DesignChoices;
    const asked = { ...input, choices: [input.choices[0]!, { prompt: "Which one?", ...choice }] };
    const error = yield* designChoices.ask(asked).pipe(Effect.flip);
    expect(error.message).toContain(message);
    expect([h.stored, h.writes, h.discarded]).toEqual([[], [], []]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("keeps a grid question's drawings on the question and publishes no page for them", () => {
  const h = harness();
  return Effect.gen(function* () {
    const designChoices = yield* DesignChoices.DesignChoices;
    const options = icons(30);
    const result = yield* designChoices.ask({
      threadId,
      localImages: false,
      choices: [{ prompt: "Which icon?", grid: true, template: svgTemplate, options }],
    });
    expect(result.mockAttachmentIds).toEqual([]);
    expect(h.stored).toEqual([]);
    expect(h.writes[0]?.choices[0]).toEqual({
      prompt: "Which icon?",
      grid: true,
      template: svgTemplate,
      options: options.map(({ mock, ...option }) => ({ ...option, drawing: mock })),
    });
  }).pipe(Effect.provide(h.layer));
});

it.effect("keeps the mocks of stored questions when interrupted as the write returns", () =>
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
