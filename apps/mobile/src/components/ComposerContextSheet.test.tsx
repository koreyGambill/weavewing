import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  Passthrough: ({ children }: { children?: unknown }) => children,
  Empty: () => null,
  sources: [] as unknown[],
}));

vi.mock("react-native", () => ({
  View: harness.Passthrough,
  ScrollView: harness.Passthrough,
  Pressable: harness.Passthrough,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("./ui/Sheet", () => ({
  Sheet: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("./ContextField", () => ({
  ContextField: ({ label, value }: { label: string; value: string | null | undefined }) => (
    <p>{`${label}: ${value ?? ""}`}</p>
  ),
}));
vi.mock("./ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("./ui/AppSymbol", () => ({ SymbolView: harness.Empty }));
vi.mock("./ui/Button", () => ({ Button: harness.Empty }));
vi.mock("./ui/Dialog", () => ({}));
vi.mock("./ui/FilePreviewModal", () => ({
  FilePreviewModal: ({ source }: { source: unknown }) => {
    harness.sources.push(source);
    return null;
  },
}));
vi.mock("./ui/VideoPreviewModal", () => ({ VideoPreviewModal: harness.Empty }));
vi.mock("./ComposerContextAttachment", () => ({ ComposerContextAttachment: harness.Empty }));
vi.mock("../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => () => undefined }));
vi.mock("../features/review/reviewDiffRendering", () => ({ REVIEW_MONO_FONT_FAMILY: "mono" }));
vi.mock("../features/review/ReviewCommentCard", () => ({
  ReviewCommentCard: harness.Empty,
  useReviewCommentColors: () => ({}),
}));
vi.mock("../features/threads/questions/SentQuestionDetails", () => ({
  SentQuestionDetails: harness.Empty,
}));
vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeId: "default", themeAppearance: "light" }),
}));
vi.mock("../features/terminal/terminalTheme", () => ({ getMobileTerminalTheme: () => ({}) }));
vi.mock("../lib/composerImages", () => ({
  composerAttachmentInlineUri: () => null,
  isFileBackedComposerAttachment: () => false,
}));
vi.mock("../lib/contextImageGallery", () => ({ contextImageGallery: () => [] }));

import {
  ComposerContextId,
  EnvironmentId,
  MessageId,
  ThreadId,
  threadQuestionCitationSource,
} from "@weave/contracts";

import { ComposerContextSheet } from "./ComposerContextSheet";

it("shows a page answer's page and full text", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComposerContextSheet
          label="Palette"
          onClose={() => undefined}
          record={{
            version: 1,
            kind: "page-answer",
            contextId: ComposerContextId.make("page-answer_thread-page"),
            label: "Palette",
            pageAttachmentId: "thread-page",
            title: "Palette",
            text: "Use the Harbor palette",
          }}
        />,
      ),
    );
    expect(container.textContent).toContain("Page: Palette");
    expect(container.textContent).toContain("Text: Use the Harbor palette");
  } finally {
    await act(async () => root.unmount());
  }
});

it("hands the viewer one source while an image is open, however often the sheet renders", async () => {
  const root = createRoot(document.createElement("div"));
  const render = () =>
    act(async () =>
      root.render(
        <ComposerContextSheet
          label="garden.jpg"
          environmentId={EnvironmentId.make("env")}
          attachments={[]}
          onClose={() => undefined}
          record={{
            version: 1,
            kind: "image",
            contextId: ComposerContextId.make("image_garden"),
            label: "garden.jpg",
            name: "garden.jpg",
            mimeType: "image/jpeg",
            attachmentId: "garden",
            sizeBytes: 1,
          }}
        />,
      ),
    );
  await render();
  await render();
  expect(harness.sources.length).toBeGreaterThan(1);
  expect(new Set(harness.sources).size).toBe(1);
  await act(async () => root.unmount());
});

it.each([
  { messageId: MessageId.make("message-1"), from: "From: An agent’s reply" },
  { messageId: threadQuestionCitationSource("Q3"), from: "From: Question Q3" },
  { messageId: MessageId.make("html-page:page-1:Cache%20plan"), from: "From: Page “Cache plan”" },
])("shows a quote's source, text and comment: $from", async ({ messageId, from }) => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ComposerContextSheet
          label="Quote"
          onClose={() => undefined}
          record={undefined}
          quote={{
            version: 1,
            environmentId: EnvironmentId.make("env-1"),
            threadId: ThreadId.make("thread-1"),
            messageId,
            text: "One shared copy",
            comment: "Is it worth it?",
            start: 0,
            end: 15,
            prefix: "",
            suffix: "",
          }}
        />,
      ),
    );
    expect(container.textContent).toContain(from);
    expect(container.textContent).toContain("Text: One shared copy");
    expect(container.textContent).toContain("Comment: Is it worth it?");
    expect(container.textContent).not.toContain("Context unavailable");
  } finally {
    await act(async () => root.unmount());
  }
});
