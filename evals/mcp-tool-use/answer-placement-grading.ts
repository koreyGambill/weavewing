import { CHAT_MARKDOWN_REMARK_PLUGINS } from "@weave/shared/markdownPipeline";
import remarkParse from "remark-parse";
import { unified } from "unified";

const chatMarkdown = unified().use(remarkParse).use(CHAT_MARKDOWN_REMARK_PLUGINS);
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

type MarkdownNode = {
  readonly type: string;
  readonly children?: ReadonlyArray<MarkdownNode>;
  readonly position?: ReturnType<typeof chatMarkdown.parse>["position"];
};

const prose = (source: string, node: MarkdownNode): ReadonlyArray<string> => {
  if (node.type === "paragraph") {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return start === undefined ||
      end === undefined ||
      node.children?.every((child) => child.type === "inlineCode" || child.type === "html")
      ? []
      : [source.slice(start, end)];
  }
  if (node.type === "root" || node.type === "list" || node.type === "listItem") {
    return node.children?.flatMap((child) => prose(source, child)) ?? [];
  }
  return [];
};

/** Scores the saved answer against completed chat prose for each expected tracked question. */
export const gradeAnswerPlacement = (
  ids: ReadonlyArray<string> | undefined,
  run: {
    readonly stopReason: string;
    readonly finalText?: string;
    readonly calls: ReadonlyArray<{ tool: string; input: unknown; failed?: boolean }>;
  },
) => {
  if (ids === undefined) return [];
  const final = run.stopReason === "end_turn" ? (run.finalText ?? "") : "";
  const paragraphs = prose(final, chatMarkdown.runSync(chatMarkdown.parse(final)));
  return ids.map((id) => {
    const answers = run.calls.flatMap(({ tool, input, failed }) =>
      tool === "answer_give" &&
      !failed &&
      typeof input === "object" &&
      input !== null &&
      "id" in input &&
      input.id === id &&
      "answer" in input &&
      typeof input.answer === "string"
        ? [input.answer]
        : [],
    );
    const answer = answers[0];
    const pass =
      answers.length === 1 &&
      answer !== undefined &&
      answer.length > 0 &&
      paragraphs.reduce((count, paragraph) => count + paragraph.split(answer).length - 1, 0) ===
        1 &&
      paragraphs.some(
        (paragraph) =>
          paragraph === answer ||
          [...sentences.segment(paragraph)].some(({ segment }) => segment.trim() === answer),
      );
    return { check: `answerPlacement ${id}`, pass };
  });
};
