import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { GUIDE_TOPICS as SHARED_TOPICS, type GuideTopicName } from "@weave/shared/guideTopics";

import * as ServerSettings from "../serverSettings.ts";
import { designChoices } from "./topics/designChoices.ts";
import { pages } from "./topics/pages.ts";

const TEXT: Record<GuideTopicName, string> = { pages, "design-choices": designChoices };

/** Each topic's text is a file in `topics/`; its name and summary come from the shared list. */
export const GUIDE_TOPICS = SHARED_TOPICS.map((topic) => ({
  ...topic,
  markdown: TEXT[topic.name],
}));

const topicList = (names: ReadonlyArray<string>) =>
  GUIDE_TOPICS.filter(({ name }) => names.includes(name))
    .map((topic) => `- \`${topic.name}\`: ${topic.summary}`)
    .join("\n");

export class GuideTopicNotFoundError extends Schema.TaggedError<GuideTopicNotFoundError>()(
  "GuideTopicNotFoundError",
  { topic: Schema.String, available: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return this.available.length === 0
      ? `There is no guide topic "${this.topic}". No topics are turned on.`
      : `There is no guide topic "${this.topic}". Topics:\n${topicList(this.available)}`;
  }
}

export class Guide extends Context.Service<
  Guide,
  {
    /** The topic's Markdown, or the topic list when no topic is given. Turned-off topics are unknown. */
    readonly read: (topic: string | undefined) => Effect.Effect<string, GuideTopicNotFoundError>;
    /** Whether any topic is turned on, so `guide` is worth listing. */
    readonly anyTopicOn: Effect.Effect<boolean>;
  }
>()("weave/guide/Guide") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  // A settings file that cannot be read leaves every topic on, as the default does.
  const topicsOn = settings.settingsOfCaller.pipe(
    Effect.map(({ disabledGuideTopics }) =>
      GUIDE_TOPICS.map(({ name }): string => name).filter(
        (name) => !disabledGuideTopics.includes(name),
      ),
    ),
    Effect.orElseSucceed(() => GUIDE_TOPICS.map(({ name }): string => name)),
  );

  const read = Effect.fn("Guide.read")(function* (topic: string | undefined) {
    const on = yield* topicsOn;
    if (topic === undefined) {
      return on.length === 0
        ? "No guide topics are turned on."
        : `Guide topics. Call guide with one to read it.\n${topicList(on)}`;
    }
    const name = topic.trim().toLowerCase();
    const found = GUIDE_TOPICS.find((entry) => entry.name === name && on.includes(name));
    if (found === undefined) return yield* new GuideTopicNotFoundError({ topic, available: on });
    return found.markdown;
  });

  return Guide.of({ read, anyTopicOn: Effect.map(topicsOn, (on) => on.length > 0) });
});

export const layer = Layer.effect(Guide, make);
