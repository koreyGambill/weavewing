import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { designChoices } from "./topics/designChoices.ts";
import { pages } from "./topics/pages.ts";

/** Each topic is a file in `topics/`; its summary is the one line the topic list shows. */
export const GUIDE_TOPICS = [pages, designChoices];

const topicList = GUIDE_TOPICS.map((topic) => `- \`${topic.name}\`: ${topic.summary}`).join("\n");

export class GuideTopicNotFoundError extends Schema.TaggedError<GuideTopicNotFoundError>()(
  "GuideTopicNotFoundError",
  { topic: Schema.String },
) {
  override get message(): string {
    return `There is no guide topic "${this.topic}". Topics:\n${topicList}`;
  }
}

export class Guide extends Context.Service<
  Guide,
  {
    /** The topic's Markdown, or the topic list when no topic is given. */
    readonly read: (topic: string | undefined) => Effect.Effect<string, GuideTopicNotFoundError>;
  }
>()("weave/guide/Guide") {}

const read = Effect.fn("Guide.read")(function* (topic: string | undefined) {
  if (topic === undefined) return `Guide topics. Call guide with one to read it.\n${topicList}`;
  const found = GUIDE_TOPICS.find(({ name }) => name === topic.trim().toLowerCase());
  if (found === undefined) return yield* new GuideTopicNotFoundError({ topic });
  return found.markdown;
});

export const layer = Layer.succeed(Guide, Guide.of({ read }));
