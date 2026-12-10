import type { ThreadDesignAskInput, ThreadWorkspaceError } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import { ThreadWorkspace } from "./ThreadWorkspace.ts";

/** A mock is body HTML; the group's shared stylesheet goes in each mock's head. */
const mockDocument = (body: string, css: string | undefined) =>
  `<!doctype html><html><head><meta charset="utf-8">${css ? `<style>${css}</style>` : ""}</head><body>${body}</body></html>`;

/**
 * Design choices: questions an agent asks together about one design, each option with an
 * optional mock page. Answers go through the ordinary question flow.
 */
export class DesignChoices extends Context.Service<
  DesignChoices,
  {
    /**
     * Publishes each option's mock as a sandboxed page of the thread, then stores the group and
     * its questions in one write; a failure leaves no mock behind.
     */
    readonly ask: (
      input: ThreadDesignAskInput & { readonly localImages: boolean },
    ) => Effect.Effect<
      {
        readonly groupId: string;
        readonly questionIds: ReadonlyArray<string>;
        /** The pages it published, which go when the thread is deleted. */
        readonly mockAttachmentIds: ReadonlyArray<string>;
      },
      ThreadWorkspaceError | HtmlRender.HtmlRenderPrepareError | HtmlRender.HtmlRenderStoreError
    >;
  }
>()("weave/threadWorkspace/DesignChoices") {}

const make = Effect.gen(function* () {
  const workspace = yield* ThreadWorkspace;
  const htmlRender = yield* HtmlRender.HtmlRender;

  const ask = Effect.fn("DesignChoices.ask")(function* (
    input: ThreadDesignAskInput & { readonly localImages: boolean },
  ) {
    const published: Array<string> = [];
    const store = (mock: string) =>
      htmlRender
        .store({
          threadId: input.threadId,
          html: mockDocument(mock, input.css),
          localImages: input.localImages,
        })
        .pipe(Effect.tap((attachmentId) => Effect.sync(() => published.push(attachmentId))));
    return yield* Effect.gen(function* () {
      const choices = yield* Effect.forEach(input.choices, (choice) =>
        Effect.gen(function* () {
          const options = yield* Effect.forEach(choice.options, ({ mock, ...option }) =>
            mock === undefined
              ? Effect.succeed(option)
              : store(mock).pipe(
                  Effect.map((mockAttachmentId) => ({ ...option, mockAttachmentId })),
                ),
          );
          return { ...choice, options };
        }),
      );
      const { groupId, questionIds } = yield* workspace.designAsk({
        threadId: input.threadId,
        title: input.title,
        summary: input.summary,
        choices,
      });
      return { groupId, questionIds, mockAttachmentIds: [...published] };
    }).pipe(Effect.onError(() => htmlRender.discard(published)));
  });

  return DesignChoices.of({ ask });
});

export const layer = Layer.effect(DesignChoices, make);
