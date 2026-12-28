import { Editor, Node, type Extensions, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TextSelection } from "@tiptap/pm/state";
import { expect, it, vi } from "vite-plus/test";

import { serializeEditorDoc } from "../composer-rich-text-doc";
import { formatInlineContextReference } from "../lib/composerContextReferences";
import { captureComposerAttachmentInsertion } from "./composerAttachmentInsertion";
import { ComposerMarkdownSourceExtension } from "../composer-markdown-source";

const image = { kind: "image", contextId: "image_pending", label: "picture.png" } as const;

function createEditor(content: JSONContent, extensions: Extensions = []) {
  const editor = new Editor({
    extensions: [
      StarterKit.configure({ trailingNode: false }),
      Node.create({
        name: "composer-context-reference",
        group: "inline",
        inline: true,
        atom: true,
        addAttributes: () => ({
          kind: { default: "" },
          contextId: { default: "" },
          label: { default: "" },
          source: { default: "" },
        }),
      }),
      ...extensions,
    ],
    content,
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  return editor;
}

it.each([
  { name: "continued typing", selected: "", insertedBefore: "" },
  { name: "replaced selected text", selected: "selected", insertedBefore: "" },
  { name: "an edit before the paste point", selected: "", insertedBefore: "prefix " },
])("keeps the paste point and current caret after $name", ({ selected, insertedBefore }) => {
  const editor = createEditor({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: `Before ${selected}` }] }],
  });
  try {
    // Headless Tiptap has no mounted view, so its lifecycle getter reports destroyed.
    using _alive = vi.spyOn(editor, "isDestroyed", "get").mockReturnValue(false);
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 8, 8 + selected.length)),
    );
    const insertion = captureComposerAttachmentInsertion(editor);
    if (insertedBefore) editor.view.dispatch(editor.state.tr.insertText(insertedBefore, 1));
    editor.view.dispatch(editor.state.tr.insertText("yaz"));
    expect(insertion.insert([image])).toBe(true);
    expect(serializeEditorDoc(editor.state.doc).value).toContain(
      formatInlineContextReference(image),
    );
    insertion.dispose();
    editor.view.dispatch(editor.state.tr.insertText("maya"));

    expect(serializeEditorDoc(editor.state.doc).value).toBe(
      `${insertedBefore}Before ${formatInlineContextReference(image)} yazmaya`,
    );
  } finally {
    editor.destroy();
  }
});

const paragraph = (text: string) => ({
  type: "paragraph",
  ...(text === "" ? {} : { content: [{ type: "text", text }] }),
});

it.each([
  { place: "between a word and a space", before: "Please paint", after: " now" },
  { place: "behind a space", before: "Please paint ", after: "now" },
  { place: "between two spaces", before: "Please paint ", after: " now" },
  { place: "at the start", before: "", after: "Please paint" },
  { place: "at the start, before a space", before: "", after: " now" },
  { place: "at the end", before: "Please paint", after: "" },
  { place: "in an empty text", before: "", after: "" },
  { place: "before punctuation", before: "Please paint", after: ", now" },
  { place: "before a line break", before: "Please paint", after: "", next: "now" },
  { place: "over a selection", before: "Please ", selected: "paint", after: " now" },
])("leaves the caret behind the references $place", ({ before, selected = "", after, next }) => {
  for (const references of [[image], [image, { ...image, contextId: "image_second" }]]) {
    const editor = createEditor({
      type: "doc",
      content: [
        paragraph(before + selected + after),
        ...(next === undefined ? [] : [paragraph(next)]),
      ],
    });
    try {
      using _alive = vi.spyOn(editor, "isDestroyed", "get").mockReturnValue(false);
      const start = before.length + 1;
      editor.view.dispatch(
        editor.state.tr.setSelection(
          TextSelection.create(editor.state.doc, start, start + selected.length),
        ),
      );
      expect(captureComposerAttachmentInsertion(editor).insert(references)).toBe(true);
      editor.view.dispatch(editor.state.tr.insertText("Q"));

      const marks = references.map(formatInlineContextReference).join(" ");
      const lead = before === "" || before.endsWith(" ") ? before : `${before} `;
      const rest = after.startsWith(" ") ? after.slice(1) : after;
      expect(serializeEditorDoc(editor.state.doc).value).toBe(
        `${lead}${marks} Q${rest}${next === undefined ? "" : `\n${next}`}`,
      );
    } finally {
      editor.destroy();
    }
  }
});

it("leaves a caret that moved elsewhere where it is", () => {
  const editor = createEditor({ type: "doc", content: [paragraph("Please paint now")] });
  try {
    using _alive = vi.spyOn(editor, "isDestroyed", "get").mockReturnValue(false);
    const caretAt = (position: number) =>
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, position)),
      );
    caretAt("Please paint".length + 1);
    const insertion = captureComposerAttachmentInsertion(editor);
    caretAt("Please".length + 1);
    expect(insertion.insert([image])).toBe(true);
    editor.view.dispatch(editor.state.tr.insertText("Q"));
    expect(serializeEditorDoc(editor.state.doc).value).toBe(
      `PleaseQ paint ${formatInlineContextReference(image)} now`,
    );
  } finally {
    editor.destroy();
  }
});

it("maps source-marker rewrites before the paste point when the caret enters styled text", () => {
  const editor = createEditor(
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "bold", marks: [{ type: "bold" }] },
            { type: "text", text: " after" },
          ],
        },
      ],
    },
    [ComposerMarkdownSourceExtension],
  );
  try {
    using _alive = vi.spyOn(editor, "isDestroyed", "get").mockReturnValue(false);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)));
    const insertion = captureComposerAttachmentInsertion(editor);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3)));
    expect(editor.state.doc.textContent).toContain("**bold**");
    expect(insertion.insert([image])).toBe(true);
    expect(serializeEditorDoc(editor.state.doc).value).toBe(
      `**bold** after ${formatInlineContextReference(image)} `,
    );
  } finally {
    editor.destroy();
  }
});

it("gives up the paste point when the prompt is replaced wholesale", () => {
  const editor = createEditor({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Hello world" }] }],
  });
  try {
    using _alive = vi.spyOn(editor, "isDestroyed", "get").mockReturnValue(false);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 7)));
    const insertion = captureComposerAttachmentInsertion(editor);
    editor.commands.setContent(
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hello world @src/a.ts" }] },
        ],
      },
      { emitUpdate: false },
    );
    expect(insertion.insert([image])).toBe(false);
    expect(serializeEditorDoc(editor.state.doc).value).toBe("Hello world @src/a.ts");
  } finally {
    editor.destroy();
  }
});

it("keeps a pending image reference as text inside a code block", () => {
  const editor = createEditor({
    type: "doc",
    content: [{ type: "codeBlock", content: [{ type: "text", text: "Before " }] }],
  });
  try {
    using _alive = vi.spyOn(editor, "isDestroyed", "get").mockReturnValue(false);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)));
    const insertion = captureComposerAttachmentInsertion(editor);
    editor.view.dispatch(editor.state.tr.insertText("yaz"));
    expect(insertion.insert([image])).toBe(true);
    editor.view.dispatch(editor.state.tr.insertText("maya"));
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.firstChild?.type.name).toBe("codeBlock");
    expect(editor.state.doc.firstChild?.textContent).toBe(
      `Before ${formatInlineContextReference(image)} yazmaya`,
    );
  } finally {
    editor.destroy();
  }
});

it.each([
  { finishesFirst: "first", before: "Before ", after: "" },
  { finishesFirst: "second", before: "Before ", after: "" },
  { finishesFirst: "first", before: "Compare", after: " screenshots" },
])(
  "keeps two pastes at $before|$after in paste order when the $finishesFirst image prepares first",
  ({ finishesFirst, before, after }) => {
    const editor = createEditor({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: before + after }] }],
    });
    try {
      using _alive = vi.spyOn(editor, "isDestroyed", "get").mockReturnValue(false);
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, before.length + 1)),
      );
      const firstImage = { ...image, contextId: "image_first", label: "first.png" };
      const secondImage = { ...image, contextId: "image_second", label: "second.png" };
      const first = captureComposerAttachmentInsertion(editor);
      const second = captureComposerAttachmentInsertion(editor);
      if (finishesFirst === "second") expect(second.insert([secondImage])).toBe(true);
      expect(first.insert([firstImage])).toBe(true);
      if (finishesFirst === "first") expect(second.insert([secondImage])).toBe(true);

      expect(serializeEditorDoc(editor.state.doc).value).toBe(
        `${before.trimEnd()} ${formatInlineContextReference(firstImage)} ${formatInlineContextReference(secondImage)} ${after.trimStart()}`,
      );
    } finally {
      editor.destroy();
    }
  },
);
