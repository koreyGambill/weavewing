import {
  isThreadQuestionRecord,
  type QuestionChipRoom,
  threadQuestionChipParts,
} from "@weave/client-runtime/state/thread-questions";
import { formatAttachmentSize } from "@weave/client-runtime/state/attachments";
import {
  formatComposerContextHref,
  replaceComposerContextReferences,
  sanitizeComposerContextLabel,
} from "@weave/shared/composerContextReferences";
import { imageMimeType } from "@weave/shared/image";
import { videoMimeType } from "@weave/shared/video";
import { THREAD_QUESTION_COMMENTS_ARTIFACT_ID, type ComposerContextRecord } from "@weave/contracts";

import type { CONTEXT_CHIP_ICON_SOURCES } from "./contextChipIcons.generated";
import { resolveMarkdownFileIcon, type MarkdownFileIcon } from "./markdownLinks";
import {
  flattenThemeColor,
  isDarkThemeColor,
  themeAccentWithContrast,
  type MobileThemeVariables,
} from "./mobileTheme";

export type ContextChipIcon = keyof typeof CONTEXT_CHIP_ICON_SOURCES;

interface ContextChipPresentation {
  readonly accent?: string;
  readonly icon: ContextChipIcon | null;
}

/**
 * These are the sRGB form of the same OKLCH set web uses, so a chip looks the same on every
 * surface. See `ContextChip.tsx`.
 */
const CONTEXT_CHIP_PRESENTATIONS = {
  image: { accent: "#0090cd", icon: "image" },
  video: { accent: "#d06217", icon: "film" },
  file: { accent: "#0090cd", icon: null },
  mention: { accent: "#0096af", icon: null },
  terminal: { accent: "#009f6e", icon: "terminal" },
  element: { accent: "#b87501", icon: "mouse-pointer-click" },
  "preview-annotation": {
    accent: "#b87501",
    icon: "mouse-pointer-click",
  },
  "review-comment": { accent: "#8a70dd", icon: "message-circle" },
  // An answer to an agent question; a discussion of one keeps the review comment's glyph.
  "artifact-answer": { accent: "#8a70dd", icon: "circle-question-mark" },
  "pull-request": {
    accent: "#7079e4",
    icon: "git-pull-request-arrow",
  },
  skill: { accent: "#b261be", icon: "skill" },
  thread: {
    accent: "#009c96",
    icon: "messages-square",
  },
  // A machine: the record carries only its identity, so every machine wears one glyph.
  environment: { accent: "#3f9a4f", icon: "server" },
  // An earlier response the message replies to. Mobile shows it as a plain labelled chip.
  response: { accent: "#7f8793", icon: null },
  // A QA change the message discusses, added by the waiting list's Discuss.
  "waiting-item": { accent: "#7f8793", icon: "message-circle" },
  // Text an html_render page added to the composer when the user clicked one of its buttons.
  "page-answer": { accent: "#7f8793", icon: "message-circle" },
  // Text quoted from a reply, a question or a page.
  citation: { accent: "#7f8793", icon: "quote" },
  // A goal cited from a goal menu on web; mobile has no goal glyph, so it is a plain chip.
  goal: { accent: "#7f8793", icon: null },
} as const satisfies Record<string, ContextChipPresentation>;

const CHIP_CONTRAST = 5;

const readableChipAccents = new Map<string, string>();

/**
 * A chip keeps one color per theme so it looks the same in a message, a reply and the composer,
 * which means it must read on all of them; the user bubble is usually the hardest. A surface
 * whose text is the opposite shade, like Material You's primary-colored light bubble, can't share
 * a color with the canvas, so chips are matched only against surfaces like the one they sit on.
 */
export function contextChipAccent(
  accent: string | undefined,
  theme: MobileThemeVariables,
  textColor: string,
): string | undefined {
  if (!accent) return undefined;
  const screen = theme["--color-screen"];
  const darkText = isDarkThemeColor(textColor);
  const surfaces = (
    [
      ["--color-user-bubble", "--color-user-bubble-foreground"],
      ["--color-thread-canvas", "--color-md-body"],
      ["--color-composer-surface", "--color-foreground"],
    ] as const
  )
    .filter(([, text]) => isDarkThemeColor(theme[text]) === darkText)
    .map(([surface]) => flattenThemeColor(theme[surface], screen));
  const key = [accent, ...surfaces].join();
  let readable = readableChipAccents.get(key);
  if (readable === undefined) {
    readable = themeAccentWithContrast(accent, surfaces, CHIP_CONTRAST);
    readableChipAccents.set(key, readable);
  }
  return readable;
}

export const UNAVAILABLE_CONTEXT_CHIP_PRESENTATION: ContextChipPresentation = {
  icon: "circle-dashed",
};

/** A line of the message box holds less than the web's chip, and the answer matters most. */
const COMPOSER_QUESTION_ROOM = { question: 10, answer: 24 };
/** In a sent message the answer is text beside the chip, which goes on in the next line. */
const SENT_QUESTION_ROOM = { question: 12, answer: Number.POSITIVE_INFINITY };

function questionChipParts(record: ComposerContextRecord | undefined, room: QuestionChipRoom) {
  if (record?.kind !== "artifact-answer" || !("questionId" in record)) return null;
  if (!isThreadQuestionRecord(record)) return null;
  const parts = threadQuestionChipParts(record, null, undefined, room);
  if (parts === null) return null;
  const answer = [parts.answer, parts.note ? "note" : null].filter((part) => part !== null);
  return { question: parts.question, answer: answer.join(" · ") };
}

/** What a chip says for its record, where that is more than its stored label: a question's answer. */
export function contextRecordChipLabel(record: ComposerContextRecord | undefined): string | null {
  const parts = questionChipParts(record, COMPOSER_QUESTION_ROOM);
  if (parts === null) return null;
  return parts.answer === "" ? parts.question : `${parts.question} · ${parts.answer}`;
}

/** A line that starts a list item, quote, heading or table row, which a line break would end. */
const MARKDOWN_BLOCK_LINE = /^\s*(?:[-*+]\s|\d+[.)]\s|>|#{1,6}\s|\|)/u;

/**
 * A sent message with each question's chip on a line of its own, followed by the answer. Inside a
 * list item, quote, heading or table row the chip stays in its line, and code stays as written.
 */
export function sentQuestionLines(
  text: string,
  records: ReadonlyArray<ComposerContextRecord> | undefined,
): string {
  // Marks where a line of ours begins and ends, so that the user's own line breaks stay.
  const edge = "\uE000";
  const inCode = (at: number) =>
    (text.slice(0, at).match(/^ {0,3}(?:```|~~~)/gmu)?.length ?? 0) % 2 === 1;
  const edges = new RegExp(` *${edge}(?: *${edge})* *`, "gu");
  return replaceComposerContextReferences(text, (ref) => {
    const record = records?.find((entry) => entry.contextId === ref.contextId);
    const parts = inCode(ref.start) ? null : questionChipParts(record, SENT_QUESTION_ROOM);
    if (parts === null || record === undefined)
      return `[${ref.label}${record ? "" : " (unavailable)"}](${formatComposerContextHref(ref.kind, ref.contextId)})`;
    const chip = `[${sanitizeComposerContextLabel(parts.question, ref.kind)}](${formatComposerContextHref(ref.kind, ref.contextId)})`;
    const answer = parts.answer.replace(/[\\`*_[\]<>#|~]/gu, "\\$&");
    return `${edge}${chip}${answer === "" ? "" : ` ${answer}`}${edge}`;
  })
    .split("\n")
    .map((line) => {
      if (!line.includes(edge)) return line;
      return MARKDOWN_BLOCK_LINE.test(line)
        ? line.replace(edges, " ").trimEnd()
        : line.replace(edges, "\n").replace(/^\n|\n$/gu, "");
    })
    .join("\n");
}

export function composerChipSizeSuffix(record?: {
  readonly kind?: string;
  readonly sizeBytes?: number;
}): string {
  if (record?.kind !== "file" && record?.kind !== "image") return "";
  return typeof record.sizeBytes === "number" ? formatAttachmentSize(record.sizeBytes) : "";
}

const PULL_REQUEST_CHIP_PRESENTATIONS = {
  open: { accent: "#009f6e", icon: "git-pull-request-arrow" },
  draft: { accent: "#7f8793", icon: "git-pull-request-draft" },
  merged: { accent: "#8a70dd", icon: "git-merge" },
  closed: { accent: "#d55665", icon: "git-pull-request-closed" },
} as const satisfies Record<string, ContextChipPresentation>;

export function contextChipPresentation(
  kind: string,
  record?: {
    readonly kind?: string;
    readonly name?: string;
    readonly mimeType?: string;
    readonly sectionId?: string;
    readonly artifactId?: string;
    readonly pullRequest?: {
      readonly state?: string;
      readonly isDraft?: boolean;
    };
  },
): ContextChipPresentation {
  const presentationKind =
    kind === "file" &&
    videoMimeType({
      name: record?.name ?? "",
      mimeType: record?.mimeType ?? "",
    })
      ? "video"
      : kind === "file" &&
          imageMimeType({ name: record?.name ?? "", mimeType: record?.mimeType ?? "" }) !== null
        ? "image"
        : kind === "review-comment" && record?.sectionId?.startsWith("pull-request:")
          ? "pull-request"
          : kind;
  if (presentationKind === "pull-request") {
    const pullRequest = record?.pullRequest;
    const state =
      pullRequest?.state === "open" && pullRequest.isDraft === true
        ? "draft"
        : (pullRequest?.state ?? "");
    if (Object.hasOwn(PULL_REQUEST_CHIP_PRESENTATIONS, state)) {
      return PULL_REQUEST_CHIP_PRESENTATIONS[state as keyof typeof PULL_REQUEST_CHIP_PRESENTATIONS];
    }
  }
  if (
    presentationKind === "artifact-answer" &&
    record?.artifactId === THREAD_QUESTION_COMMENTS_ARTIFACT_ID
  )
    return CONTEXT_CHIP_PRESENTATIONS["review-comment"];
  return Object.hasOwn(CONTEXT_CHIP_PRESENTATIONS, presentationKind)
    ? CONTEXT_CHIP_PRESENTATIONS[presentationKind as keyof typeof CONTEXT_CHIP_PRESENTATIONS]
    : UNAVAILABLE_CONTEXT_CHIP_PRESENTATION;
}

export type ContextChipIconRef =
  | { readonly kind: "chip"; readonly name: ContextChipIcon }
  | { readonly kind: "file"; readonly name: MarkdownFileIcon };

export function contextChipIcon(
  presentation: Pick<ContextChipPresentation, "icon">,
  fileName: string,
): ContextChipIconRef {
  return presentation.icon
    ? { kind: "chip", name: presentation.icon }
    : { kind: "file", name: resolveMarkdownFileIcon(fileName) };
}

export function contextRecordFileName(record?: object): string {
  if (record && "path" in record && typeof record.path === "string") return record.path;
  if (record && "name" in record && typeof record.name === "string") return record.name;
  return "";
}
