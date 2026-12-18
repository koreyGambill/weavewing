import { parseMarkdownWithMath } from "./markdownMath.ts";

export interface AnswerPassage {
  readonly id: string;
  readonly n: number;
  readonly messageId: string;
  readonly start: number;
  readonly end: number;
}

interface Text {
  readonly runId: string | null;
  readonly text: string;
}

/** Pass only displayed assistant replies and saved revisions from the same thread.
 * Offsets are into the unmodified Markdown. No unique match means the saved reply stays.
 */
export function matchAnswerPassages(
  messages: ReadonlyArray<Text & { readonly id: string }>,
  answers: ReadonlyArray<Text & { readonly id: string; readonly n: number }>,
): ReadonlyArray<AnswerPassage> {
  const passages: AnswerPassage[] = [];
  if (!answers.length) return passages;
  const byRun = new Map<string, (typeof messages)[number][]>();
  for (const message of messages) {
    if (!message.runId) continue;
    const list = byRun.get(message.runId);
    if (list) list.push(message);
    else byRun.set(message.runId, [message]);
  }
  const trees = new Map<string, ReturnType<typeof parseMarkdownWithMath>>();
  for (const answer of answers) {
    const quote = answer.text.trim();
    if (!answer.runId || !quote) continue;
    let match: AnswerPassage | undefined;
    for (const message of byRun.get(answer.runId) ?? []) {
      const start = message.text.indexOf(quote);
      if (start < 0) continue;
      if (match || message.text.indexOf(quote, start + 1) >= 0) {
        match = undefined;
        break;
      }
      const end = start + quote.length;
      const tree = trees.get(message.id) ?? parseMarkdownWithMath(message.text);
      trees.set(message.id, tree);
      if (!inProse(tree, message.text, start, end)) {
        match = undefined;
        break;
      }
      match = { id: answer.id, n: answer.n, messageId: message.id, start, end };
    }
    if (match) passages.push(match);
  }
  return passages
    .filter(
      (p) =>
        !passages.some(
          (q) => p !== q && p.messageId === q.messageId && p.start < q.end && q.start < p.end,
        ),
    )
    .sort((a, b) => a.start - b.start);
}

function inProse(
  tree: ReturnType<typeof parseMarkdownWithMath>,
  text: string,
  start: number,
  end: number,
) {
  const offset = text.startsWith("\uFEFF") ? 1 : 0;
  return tree.children.some((node) => {
    if (node.type !== "paragraph" || !node.position) return false;
    const from = node.position.start.offset;
    const to = node.position.end.offset;
    if (from === undefined || to === undefined || start < from + offset || end > to + offset)
      return false;
    if (start !== from + offset && !/[.!?。！？]\s+$/u.test(text.slice(from + offset, start)))
      return false;
    if (end !== to + offset && !/[.!?。！？]\s/u.test(text.slice(end - 1, end + 1))) return false;
    return node.children.every((child) => {
      if (child.type === "text" || child.type === "break") return true;
      const left = child.position?.start.offset;
      const right = child.position?.end.offset;
      if (left === undefined || right === undefined || child.type === "html") return false;
      if (left + offset >= end || right + offset <= start) return true;
      return (
        left + offset >= start &&
        right + offset <= end &&
        (child.type === "emphasis" || child.type === "strong" || child.type === "inlineCode")
      );
    });
  });
}
