import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { injectHtmlRenderBootstrap } from "@weave/shared/htmlRender";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const session = vi.hoisted(() => ({ canSend: true }));
const queuedEdit = vi.hoisted(() => ({ target: null as DraftId | null }));
vi.mock(import("./useQueuedRunEdit"), async (original) => ({
  ...(await original()),
  useQueuedRunEditTarget: () => queuedEdit.target,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => session.canSend,
}));
// No environment is connected; a thread without a shell is an ordinary thread with a composer.
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: () => null,
}));

import {
  type DraftId,
  queuedRunEditDraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { toastManager } from "../ui/toast";
import { PageAnswerComposerInView, useStagePageAnswer } from "./pageAnswerComposer";

function setup(input: { readonly canSend: boolean }) {
  session.canSend = input.canSend;
  queuedEdit.target = null;
}

const pageOf = (threadId: string) => ({
  attachmentId: `${threadId}-1b9f2c3d-0000-4000-8000-000000000001`,
  title: "Palette",
});

const PICKER = `<!doctype html><html><body>
  <button id="harbor">Harbor</button>
  <button id="meadow">Meadow</button>
  <button id="long">Long</button>
  <script>
    function report(call) {
      call.then(
        function () { parent.postMessage({ pageStatus: "added" }, "*"); },
        function (error) { parent.postMessage({ pageStatus: "refused: " + error.message }, "*"); },
      );
    }
    function pick(name) {
      return function () { report(weave.answer("Palette: " + name + "\\nNote: warmer greys")); };
    }
    document.getElementById("harbor").onclick = pick("Harbor");
    document.getElementById("meadow").onclick = pick("Meadow");
    document.getElementById("long").onclick = function () { report(weave.answer("x".repeat(4001))); };
  </script>
</body></html>`;

function pageUrl(html: string) {
  const url = URL.createObjectURL(
    new Blob([injectHtmlRenderBootstrap(html)], { type: "text/html" }),
  );
  return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
}

/** What the page reported after each `weave.answer` call; the sandboxed frame is unreadable. */
function pageStatuses() {
  const statuses: string[] = [];
  const listening = new AbortController();
  window.addEventListener(
    "message",
    (event) => {
      if (typeof event.data?.pageStatus === "string") statuses.push(event.data.pageStatus);
    },
    { signal: listening.signal },
  );
  return {
    statuses,
    [Symbol.dispose]: () => listening.abort(),
  };
}

function threadFixture(id: string) {
  const threadRef = scopeThreadRef(EnvironmentId.make("env-page"), ThreadId.make(id));
  const draft = () => useComposerDraftStore.getState().getComposerDraft(threadRef);
  return {
    threadRef,
    draft,
    [Symbol.dispose]: () => {
      useComposerDraftStore.getState().setPageAnswers(threadRef, []);
      useComposerDraftStore.getState().setPrompt(threadRef, "");
    },
  };
}

function Page(props: {
  readonly src: string;
  readonly thread: ReturnType<typeof threadFixture>;
  /** The thread that made the page; a fork shows pages its parent made. */
  readonly pageThreadId?: string;
}) {
  const onAnswer = useStagePageAnswer(
    props.thread.threadRef,
    pageOf(props.pageThreadId ?? props.thread.threadRef.threadId),
  );
  return (
    <>
      <button type="button">Send</button>
      <HtmlRenderDocument src={props.src} title="Palette" onAnswer={onAnswer} />
    </>
  );
}

it("stages each clicked choice in the thread's composer as a chip of its own", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-stage");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  using now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  using toast = vi.spyOn(toastManager, "add");
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
  expect(thread.draft()?.pageAnswers).toEqual([
    expect.objectContaining({
      kind: "page-answer",
      pageAttachmentId: pageOf("thread-page-stage").attachmentId,
      title: "Palette",
      text: "Palette: Harbor\nNote: warmer greys",
    }),
  ]);
  const contextId = thread.draft()!.pageAnswers[0]!.contextId;
  expect(thread.draft()?.prompt).toContain(`weave-context://v1/page-answer/${contextId}`);

  now.mockReturnValue(12_000);
  await frame.getByRole("button", { name: "Meadow" }).click();
  await vi.waitFor(() => expect(reports.statuses).toEqual(["added", "added"]));
  const answers = thread.draft()?.pageAnswers ?? [];
  expect(answers.map((record) => record.text)).toEqual([
    "Palette: Harbor\nNote: warmer greys",
    "Palette: Meadow\nNote: warmer greys",
  ]);
  expect(answers[1]?.contextId).not.toBe(contextId);
  for (const record of answers)
    expect(thread.draft()?.prompt).toContain(`weave-context://v1/page-answer/${record.contextId}`);

  // Away from the composer each answer replaces the one toast rather than stacking another.
  expect(toast).toHaveBeenCalledTimes(2);
  const [first, second] = toast.mock.calls.map(([options]) => options);
  expect(first).toEqual(expect.objectContaining({ type: "success", id: expect.any(String) }));
  expect(second?.id).toBe(first?.id);
});

it("raises no toast for an answer whose composer is on screen, as its chip shows it", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-composer-in-view");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(
    <PageAnswerComposerInView value>
      <Page src={picker.url} thread={thread} />
    </PageAnswerComposerInView>,
  );
  using _now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  using toast = vi.spyOn(toastManager, "add");
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
  expect(thread.draft()?.pageAnswers.map((record) => record.text)).toEqual([
    "Palette: Harbor\nNote: warmer greys",
  ]);
  expect(toast).not.toHaveBeenCalled();
});

it("refuses a second answer from the same page within a second", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-rate");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  using now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
  now.mockReturnValue(10_900);
  await frame.getByRole("button", { name: "Meadow" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses).toEqual(["added", "refused: Wait a second before adding again."]),
  );
  expect(thread.draft()?.pageAnswers.map((record) => record.text)).toEqual([
    "Palette: Harbor\nNote: warmer greys",
  ]);
});

it("refuses an answer over 4,000 characters where the page and the user can see it", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-long");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  using _now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  using toast = vi.spyOn(toastManager, "add");
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Long" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses.at(-1)).toBe("refused: The page's answer is over 4,000 characters."),
  );
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({ type: "error", title: "Not added to the composer" }),
  );

  // A refused answer still uses the page's one call a second.
  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses.at(-1)).toBe("refused: Wait a second before adding again."),
  );
  expect(thread.draft()?.pageAnswers ?? []).toEqual([]);
});

it("tells a read-only connection the answer was not added", async () => {
  setup({ canSend: false });
  using thread = threadFixture("thread-page-read-only");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses.at(-1)).toBe(
      "refused: This connection can read this thread but not send to it.",
    ),
  );
  expect(thread.draft()?.pageAnswers ?? []).toEqual([]);
});

it("adds an answer the page sends without a click, and ignores one from another window", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-unprompted");
  using unprompted = pageUrl(`<!doctype html><html><body><script>
    weave.answer("Palette: Harbor").then(
      function () { parent.postMessage({ pageStatus: "added" }, "*"); },
      function (error) { parent.postMessage({ pageStatus: "refused: " + error.message }, "*"); },
    );
  </script></body></html>`);
  using reports = pageStatuses();
  await using _screen = await render(<Page src={unprompted.url} thread={thread} />);

  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
  expect(thread.draft()?.pageAnswers.map((record) => record.text)).toEqual(["Palette: Harbor"]);

  // Listeners run in registration order, so once this one sees the message the frame's has too.
  const delivered = new Promise<void>((resolve) =>
    window.addEventListener("message", () => resolve(), { once: true }),
  );
  window.postMessage(
    { jsonrpc: "2.0", id: "forged", method: "weave/answer", params: { text: "Forged" } },
    "*",
  );
  await delivered;
  expect(thread.draft()?.pageAnswers.map((record) => record.text)).toEqual(["Palette: Harbor"]);
});

it("refuses an answer from a page another thread made, as a fork shows its parent's pages", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-fork");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(
    <Page src={picker.url} thread={thread} pageThreadId="thread-page-parent" />,
  );
  using toast = vi.spyOn(toastManager, "add");
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses.at(-1)).toBe(
      "refused: This page came from another thread, so its answers go there.",
    ),
  );
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  expect(thread.draft()?.pageAnswers ?? []).toEqual([]);
});

it("stages an answer in the queued message being edited, the draft the composer shows", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-queued-edit");
  const editDraft = queuedRunEditDraftId(thread.threadRef, "run-queued");
  queuedEdit.target = editDraft;
  using _editDraft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearComposerContent(editDraft),
  };
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
  expect(
    useComposerDraftStore
      .getState()
      .getComposerDraft(editDraft)
      ?.pageAnswers.map((record) => record.text),
  ).toEqual(["Palette: Harbor\nNote: warmer greys"]);
  expect(thread.draft()?.pageAnswers ?? []).toEqual([]);
});
