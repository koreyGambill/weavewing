import { ThreadWorkspaceError, type ThreadDesignAskInput } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as ThreadWorkspace from "./ThreadWorkspace.ts";

/** A mock is body HTML; the call's shared stylesheet goes in each mock's head. */
const mockDocument = (body: string, css: string | undefined) =>
  `<!doctype html><html><head><meta charset="utf-8">${css ? `<style>${css}</style>` : ""}</head><body>${body}</body></html>`;

/**
 * Visual questions: ordinary questions whose options each carry an optional mock page, shown as
 * picture tiles, or in a grid question an SVG drawing stored on the question itself, so a pick
 * among many small items publishes no pages. Answers go through the ordinary question flow.
 */
export class DesignChoices extends Context.Service<
  DesignChoices,
  {
    /**
     * Publishes each option's mock as a sandboxed page of the thread, then stores one question
     * per choice in one write; a failure leaves no mock behind.
     */
    readonly ask: (
      input: ThreadDesignAskInput & { readonly localImages: boolean },
    ) => Effect.Effect<
      {
        readonly questionIds: ReadonlyArray<string>;
        /** The pages it published, which go when the thread is deleted. */
        readonly mockAttachmentIds: ReadonlyArray<string>;
      },
      ThreadWorkspaceError | HtmlRender.HtmlRenderPrepareError | HtmlRender.HtmlRenderStoreError
    >;
  }
>()("weave/threadWorkspace/DesignChoices") {}

const make = Effect.gen(function* () {
  const workspace = yield* ThreadWorkspace.ThreadWorkspace;
  const htmlRender = yield* HtmlRender.HtmlRender;

  const ask = Effect.fn("DesignChoices.ask")(function* (
    input: ThreadDesignAskInput & { readonly localImages: boolean },
  ) {
    for (const choice of input.choices) {
      const problem = ThreadWorkspace.designChoiceProblem(choice);
      if (problem !== null)
        return yield* new ThreadWorkspaceError({ code: "invalid", message: problem });
    }
    const published: Array<string> = [];
    let committed = false;
    // Each page is recorded as it is written, so an interrupt can always discard what exists.
    const store = (mock: string) =>
      htmlRender
        .store({
          threadId: input.threadId,
          html: mockDocument(mock, input.css),
          localImages: input.localImages,
        })
        .pipe(
          Effect.tap((attachmentId) => Effect.sync(() => published.push(attachmentId))),
          Effect.uninterruptible,
        );
    return yield* Effect.gen(function* () {
      const choices = yield* Effect.forEach(input.choices, (choice) =>
        Effect.gen(function* () {
          const options = yield* Effect.forEach(choice.options, ({ mock, ...option }) =>
            mock === undefined
              ? Effect.succeed(option)
              : choice.grid === true
                ? Effect.succeed({ ...option, drawing: mock })
                : store(mock).pipe(
                    Effect.map((mockAttachmentId) => ({ ...option, mockAttachmentId })),
                  ),
          );
          return { ...choice, options };
        }),
      );
      // Once stored, the questions name the pages, so they must outlive an interrupt.
      const { questionIds } = yield* workspace
        .designAsk({ threadId: input.threadId, choices })
        .pipe(
          Effect.tap(() => Effect.sync(() => (committed = true))),
          Effect.uninterruptible,
        );
      return { questionIds, mockAttachmentIds: [...published] };
    }).pipe(Effect.onError(() => (committed ? Effect.void : htmlRender.discard(published))));
  });

  return DesignChoices.of({ ask });
});

export const layer = Layer.effect(DesignChoices, make);
