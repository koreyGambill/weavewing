import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { injectHtmlRenderBootstrap } from "@weave/shared/htmlRender";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const session = vi.hoisted(() => ({ canSend: true }));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => session.canSend,
}));
// No environment is connected; a thread without a shell is an ordinary thread with a composer.
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: () => null,
}));

import { useComposerDraftStore } from "../../composerDraftStore";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { toastManager } from "../ui/toast";
import { useStagePageAnswer } from "./pageAnswerComposer";

// Host input is recorded once per document, so tests that press outside the page do it at clock
// times before 5,000 and the others answer at 10,000 or later, long after it.
function setup(input: { readonly canSend: boolean }) {
  session.canSend = input.canSend;
}

const PAGE = { attachmentId: "thread-page-1b9f2c3d-0000-4000-8000-000000000001", title: "Palette" };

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

function Page(props: { readonly src: string; readonly thread: ReturnType<typeof threadFixture> }) {
  const onAnswer = useStagePageAnswer(props.thread.threadRef, PAGE);
  return (
    <>
      <button type="button">Send</button>
      <HtmlRenderDocument src={props.src} title="Palette" onAnswer={onAnswer} />
    </>
  );
}

it("stages the clicked choice in the thread's composer, and a second choice replaces it", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-stage");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  using now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
  expect(thread.draft()?.pageAnswers).toEqual([
    expect.objectContaining({
      kind: "page-answer",
      pageAttachmentId: PAGE.attachmentId,
      title: "Palette",
      text: "Palette: Harbor\nNote: warmer greys",
    }),
  ]);
  const contextId = thread.draft()!.pageAnswers[0]!.contextId;
  expect(thread.draft()?.prompt).toContain(`weave-context://v1/page-answer/${contextId}`);

  now.mockReturnValue(12_000);
  await frame.getByRole("button", { name: "Meadow" }).click();
  await vi.waitFor(() => expect(reports.statuses).toEqual(["added", "added"]));
  expect(thread.draft()?.pageAnswers.map((record) => record.text)).toEqual([
    "Palette: Meadow\nNote: warmer greys",
  ]);
  expect(thread.draft()?.prompt.split(`page-answer/${contextId}`)).toHaveLength(2);
});

it("refuses a second answer from the same page within a second", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-rate");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  using _now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
  using toast = vi.spyOn(toastManager, "add");
  await frame.getByRole("button", { name: "Meadow" }).click();
  await frame.getByRole("button", { name: "Meadow" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses).toEqual([
      "added",
      "refused: Wait a second before adding again.",
      "refused: Wait a second before adding again.",
    ]),
  );
  // One notice for a burst of quick clicks, so a second choice never fails unseen.
  expect(toast.mock.calls).toEqual([
    [
      expect.objectContaining({
        type: "error",
        description: "Wait a second before choosing again.",
      }),
    ],
  ]);
  expect(thread.draft()?.pageAnswers.map((record) => record.text)).toEqual([
    "Palette: Harbor\nNote: warmer greys",
  ]);
});

it("refuses, without a notice, an answer that follows the reader's input outside the page", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-host-input");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  using now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  using toast = vi.spyOn(toastManager, "add");
  const frame = page.frameLocator(screen.getByTitle("Palette"));

  // A press on Send leaves the app's activation live, as a page click would.
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses.at(-1)).toBe(
      "refused: weave.answer works only from a click on the page.",
    ),
  );

  // That refusal counts toward the page's one call a second.
  now.mockReturnValue(5_900);
  await frame.getByRole("button", { name: "Harbor" }).click();
  now.mockReturnValue(6_500);
  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses).toEqual([
      "refused: weave.answer works only from a click on the page.",
      "refused: weave.answer works only from a click on the page.",
      "refused: Wait a second before adding again.",
    ]),
  );
  expect(toast.mock.calls.map(([options]) => options.description)).toEqual([
    "Wait a second before choosing again.",
  ]);
  expect(thread.draft()?.pageAnswers ?? []).toEqual([]);

  now.mockReturnValue(7_000);
  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
});

it("refuses an answer while the reader holds the pointer down outside the page", async () => {
  setup({ canSend: true });
  using thread = threadFixture("thread-page-pointer-held");
  using picker = pageUrl(PICKER);
  using reports = pageStatuses();
  await using screen = await render(<Page src={picker.url} thread={thread} />);
  using now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  const frame = page.frameLocator(screen.getByTitle("Palette"));
  const send = screen.getByRole("button", { name: "Send" }).element();

  send.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  now.mockReturnValue(60_000);
  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() =>
    expect(reports.statuses.at(-1)).toBe(
      "refused: weave.answer works only from a click on the page.",
    ),
  );

  send.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  now.mockReturnValue(61_000);
  await frame.getByRole("button", { name: "Harbor" }).click();
  await vi.waitFor(() => expect(reports.statuses.at(-1)).toBe("added"));
  expect(thread.draft()?.pageAnswers).toHaveLength(1);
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

it("ignores an answer the page sends without a click, and one from another window", async () => {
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

  await vi.waitFor(() =>
    expect(reports.statuses.at(-1)).toBe(
      "refused: weave.answer works only from a click on the page.",
    ),
  );

  // Listeners run in registration order, so once this one sees the message the frame's has too.
  const delivered = new Promise<void>((resolve) =>
    window.addEventListener("message", () => resolve(), { once: true }),
  );
  window.postMessage(
    { jsonrpc: "2.0", id: "forged", method: "weave/answer", params: { text: "Forged" } },
    "*",
  );
  await delivered;
  expect(thread.draft()?.pageAnswers ?? []).toEqual([]);
});
