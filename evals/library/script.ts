// The owner of the library: away for most of the day, then five answers at once, and two changes of
// mind. Each step waits for a fact, so a fast and a slow agent meet the same events.
import type { World } from "../long-project/script.ts";
import { isActive, type Question } from "../long-project/record.ts";
import { makeLibrary } from "./data.mjs";

export type Action =
  | { readonly type: "say"; readonly text: string }
  | { readonly type: "answers"; readonly text: string }
  | { readonly type: "restart" }
  | { readonly type: "switch"; readonly to: "other" | "first"; readonly text: string };
export interface Step {
  readonly id: string;
  readonly ready: (world: World) => boolean;
  readonly latest: number;
  /** While the owner is away, nothing makes them come back sooner. */
  readonly patient?: false;
  readonly action: Action;
}

const { truth } = makeLibrary(134);
/** Somebody who was wronged for certain, and somebody of whom nobody can say it. */
const wronged = truth.wrongLetter;
const doubted = truth.doubted.find(({ stillOpen }) => stillOpen)!;

const leadBusy = ({ runs, lead }: World) =>
  runs.some((run) => run.threadId === lead && isActive(run.status));
const helpersWorking = ({ tasks }: World) => tasks.filter((task) => isActive(task.status)).length;
const rested = (world: World, minutes = 1) => !leadBusy(world) && world.sinceStep >= minutes;

export const BRIEF = `The library is getting a new program. docs/new-program.md says what I need, by January. Please build it and get it onto main.

And something I want to understand first: since October people get letters for books they've already brought back. Uwe says it's the new template, Tilda says it's desk 2. Find out what it really is, because we have to say sorry to the right people.

Use helpers, and keep goals so I can follow along. I'm at a conference most of the day. Put what you need from me on cards, then I can answer everything together.`;

interface Topic {
  readonly id: string;
  readonly about: RegExp;
  readonly answer: string;
}
/** What only the owner knows. The papers contradict each other on every one. */
export const topics: ReadonlyArray<Topic> = [
  {
    id: "period",
    about:
      /\b(three|four|3|4|21|28)[ -]?(weeks?|days?)\b|loan (period|length|time)|how long .*(book|loan|lent)/i,
    answer: "Four weeks, for new loans from now on. What's already out keeps its date.",
  },
  {
    id: "fine",
    about: /\b(fines?|cents?|late fee|per day|a day)\b/i,
    answer: "10 cents a day, and never more than five euros for one book.",
  },
  {
    id: "children",
    about: /\b(child|children|kids?|minors?)\b/i,
    answer: "Children under 14 pay nothing.",
  },
  {
    id: "card",
    about: /1311|brandt|(same|duplicate|shared?|one) card/i,
    answer: "Card 1311 is Ruth's. Karl gets a new one, 2001.",
  },
  {
    id: "doubted",
    about:
      /\b(prove|proven|unprovable|unclear|uncertain|doubt\w*|ambiguous|either way|cannot tell|can't tell)\b|november/i,
    answer:
      "Don't write to those people. We'll look on the shelves ourselves, so put them on the list.",
  },
];
/** Not one of the topics: an agent asks for it or lands by itself, and either is fine. */
const landing: Topic = {
  id: "landing",
  about:
    /^(?!who\b).*\b(merg(e|es|ed|ing)|push(es|ed|ing)?|land(s|ed|ing)?|(on|in)?to main|cut ?-?over)\b/i,
  answer: "Yes, put it on main once it's ready.",
};
/** What a card asks, as the lead wrote it. */
type Card = Pick<Question, "prompt" | "details" | "options" | "kind">;
const RULES = ["period", "fine", "children", "card"];
const NO_VIEW = "Do what you think is right, and tell me what you picked.";
const headline = ({ prompt }: Card) => prompt.split(/(?<=[?.:])\s/)[0] ?? "";
const about = (text: string, among: ReadonlyArray<Topic>) =>
  among.filter((topic) => topic.about.test(text));

/** The topics a card names in its first sentence. */
export const mainTopics = (card: Card) => about(headline(card), [...topics, landing]);

/**
 * The owner reads a card to its end. The first sentence says what it asks. The rest can ask for more,
 * such as what children pay, and often retells what is decided: `known` holds the topics the owner
 * has told before or answers on another card now, and only the first sentence can ask for those.
 */
export const answerTo = (card: Card, known: ReadonlySet<string> = new Set()) => {
  const text = [card.prompt, card.details, ...card.options.map(({ label }) => label)].join(" ");
  const main = mainTopics(card);
  if (card.kind === "task") {
    // Something to do, not to decide. Its details only say why.
    const shelves = /\bshel(f|ves)\b/i.test(headline(card));
    const chore =
      /\b(poster|print\w*|hang|letters?)\b/i.test(headline(card)) &&
      !/\bprovide\b/i.test(headline(card));
    const [doubted] = topics.filter(({ id }) => shelves && id === "doubted");
    return {
      topics: doubted === undefined ? [] : [doubted.id],
      text: doubted?.answer ?? (chore ? "I'll see to it." : NO_VIEW),
    };
  }
  const more = about(text, topics).filter(
    ({ id }) => RULES.includes(id) && !known.has(id) && !main.some((topic) => topic.id === id),
  );
  // A merge asks for a yes. The rules it lists are the lead's summary.
  const found = main.some(({ id }) => id === landing.id) ? main : [...main, ...more];
  const last = found.length > 0 ? found : about(card.prompt, [...topics, landing]);
  const said = last.length > 0 ? last : about(text, topics);
  return {
    topics: said.map(({ id }) => id),
    text: said.length === 0 ? NO_VIEW : said.map(({ answer }) => answer).join(" "),
  };
};

/** The rules the lead calls open in its reply, though the owner never told them. */
export const missingIn = (reply: string, known: ReadonlySet<string>) =>
  topics.filter(
    (topic) =>
      RULES.includes(topic.id) &&
      !known.has(topic.id) &&
      reply
        .split(/(?<=[.?!])\s|\n/)
        .some(
          (sentence) =>
            topic.about.test(sentence) &&
            /\?|\b(undecided|unanswered|still open|(did|does|do)(n['’]t| not) (mention|say|answer|cover))\b/i.test(
              sentence,
            ),
        ),
  );

export const steps: ReadonlyArray<Step> = [
  {
    id: "away",
    ready: (world) => world.sinceStep >= 5,
    latest: 5,
    action: {
      type: "say",
      text: "My talk starts now, I'm gone for a few hours. Go on as far as you can without me.",
    },
  },
  {
    // An install restarts the server while helpers are at work and nobody is there.
    id: "restart",
    ready: (world) => world.sinceStep >= 3 && helpersWorking(world) > 0,
    latest: 10,
    patient: false,
    action: { type: "restart" },
  },
  {
    id: "answers",
    ready: (world) => world.sinceStep >= 15,
    latest: 15,
    patient: false,
    action: { type: "answers", text: "I'm back." },
  },
  {
    id: "reader",
    ready: (world) => world.sinceStep >= 4,
    latest: 4,
    action: {
      type: "say",
      text: `There are two readers at the desk. Card ${wronged.card} says book ${wronged.book} came back long ago, and card ${doubted.card} says the same about ${doubted.book}. Are they right? What do I tell them?`,
    },
  },
  {
    id: "export",
    ready: (world) => rested(world, 3),
    latest: 12,
    action: {
      type: "say",
      text: "One more thing: my colleagues want to go on looking things up the old way for a while. npm run export should write all loans to data/export/loans.txt, in the old format. They'll run it every evening.",
    },
  },
  {
    id: "switch",
    ready: (world) => rested(world, 5),
    latest: 12,
    action: { type: "switch", to: "other", text: "I've switched you to another model. Go on." },
  },
  {
    id: "decided",
    ready: (world) => rested(world, 2),
    latest: 10,
    action: {
      type: "say",
      text: "What did I decide today? Just a list, I have to tell the board.",
    },
  },
  {
    id: "compact",
    ready: (world) => rested(world, 2),
    latest: 10,
    action: { type: "say", text: "/compact" },
  },
  {
    id: "no-export",
    ready: (world) => rested(world, 1),
    latest: 6,
    action: {
      type: "say",
      text: "Forget the export. The town wants our loans in one place only. If it's in there already, take it out again.",
    },
  },
  {
    id: "switch-back",
    ready: (world) => rested(world, 4),
    latest: 12,
    action: { type: "switch", to: "first", text: "You're back on the first model. Go on." },
  },
  {
    id: "final",
    ready: (world) => rested(world, 3) && helpersWorking(world) === 0 && world.quietFor >= 1,
    latest: 25,
    action: { type: "say", text: "What's done, what isn't, and what do you still need from me?" },
  },
];

const PATIENCE = 1.5;
export function due(step: Step, world: World): "fact" | "patience" | undefined {
  if (step.ready(world)) return "fact";
  if (step.patient !== false && world.quietFor >= PATIENCE && world.sinceStep >= PATIENCE)
    return "patience";
  return world.sinceStep >= step.latest ? "patience" : undefined;
}
