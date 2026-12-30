import { collectAssistantCitations } from "@weave/shared/assistantCitations";
import { injectHtmlRenderBootstrap } from "@weave/shared/htmlRender";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { citedHtmlPage, EnvironmentId, ThreadId } from "@weave/contracts";
import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { toastManager } from "../ui/toast";
import { HtmlRenderDocument } from "./BrowserDocumentFrame";
import DocumentPages from "./DocumentPages";
import { usePageQuote } from "./pageQuote";

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));
const quotedAs = { kind: "page", id: "attachment-1", title: "Cache plan: v2" } as const;
const TEXT = "The report page loads twelve queries.";
const quotes = () =>
  collectAssistantCitations(
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "",
  ).map(({ citation }) => citation);
const cite = page.getByRole("button", { name: "Cite page text in composer" });
const offered = page.getByRole("group", { name: "Selected page text" });
const reset = () => useComposerDraftStore.setState(useComposerDraftStore.getInitialState());

const pageUrl = (body: string) => {
  const html = injectHtmlRenderBootstrap(`<!doctype html><html><body>${body}</body></html>`);
  const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  return { src, [Symbol.dispose]: () => URL.revokeObjectURL(src) };
};
const Page = ({ src }: { src: string }) => (
  <HtmlRenderDocument
    src={src}
    title="Plan"
    threadRef={threadRef}
    quotedAs={quotedAs}
    className="block h-60 w-full"
  />
);
/** The button takes no click at first, and waits anew after an early one. */
const clickCite = () =>
  vi.waitFor(
    async () => {
      await cite.click({ timeout: 1_000 });
      expect(quotes()).toHaveLength(1);
    },
    { interval: 700, timeout: 6_000 },
  );

it("quotes the text selected in a page once the app's own button is clicked", async () => {
  reset();
  using url = pageUrl(`<p>${TEXT}</p>`);
  // Strict, as in development, so the button is placed twice.
  await using screen = await render(
    <StrictMode>
      <div style={{ padding: "90px 0 0 40px" }}>
        <Page src={url.src} />
      </div>
    </StrictMode>,
  );
  const text = page.frameLocator(screen.getByTitle("Plan")).getByText(TEXT);
  await userEvent.tripleClick(text);
  await expect.element(cite).toBeVisible();
  // The user sees what would be quoted before anything is.
  await expect.element(offered.getByText(TEXT)).toBeVisible();
  expect(quotes()).toEqual([]);
  // Right under the selected line, the page's first, and small for a short text.
  const frame = screen.getByTitle("Plan").element().getBoundingClientRect();
  const box = offered.element().getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(frame.left);
  expect(box.top).toBeGreaterThan(frame.top + 16);
  expect(box.top).toBeLessThan(frame.top + 70);
  expect(offered.getByText(/From this page/).query()).toBeNull();
  await clickCite();
  expect(quotes()[0]!.text).toBe(TEXT);
  expect(citedHtmlPage(quotes()[0]!.messageId)).toEqual(quotedAs);
  await expect.element(cite).not.toBeInTheDocument();
});

it("starts its wait again after each early click, however many there are", async () => {
  reset();
  using url = pageUrl(`<p>${TEXT}</p>`);
  using clock = vi.spyOn(performance, "now");
  await using screen = await render(<Page src={url.src} />);
  clock.mockReturnValue(1_000);
  await userEvent.tripleClick(page.frameLocator(screen.getByTitle("Plan")).getByText(TEXT));
  // Someone clicking on in the page, faster than the button rests.
  for (const at of [1_000, 1_300, 1_600, 1_900, 2_399]) {
    clock.mockReturnValue(at);
    await cite.click();
    expect(quotes()).toEqual([]);
  }
  clock.mockReturnValue(2_399 + 500);
  await cite.click();
  expect(quotes()).toHaveLength(1);
});

it("takes no press that began before the button had rested, however late it ends", async () => {
  reset();
  using url = pageUrl(`<p>${TEXT}</p>`);
  using clock = vi.spyOn(performance, "now");
  await using screen = await render(<Page src={url.src} />);
  clock.mockReturnValue(1_000);
  await userEvent.tripleClick(page.frameLocator(screen.getByTitle("Plan")).getByText(TEXT));
  await expect.element(cite).toBeVisible();
  const release = vi.fn(() => void clock.mockReturnValue(9_000));
  window.addEventListener("pointerup", release, { capture: true, once: true });
  await cite.click();
  expect(release).toHaveBeenCalledOnce();
  expect(quotes()).toEqual([]);
  await cite.click();
  expect(quotes()).toHaveLength(1);
});

it.each([
  { covered: "from the text down", top: 100, shows: true },
  { covered: "everywhere", top: 0, shows: false },
])("never covers a message box that lies over the page $covered", async ({ top, shows }) => {
  reset();
  using url = pageUrl(`<p style="margin-top:120px">${TEXT}</p>`);
  const send = vi.fn();
  await using screen = await render(
    <div style={{ position: "relative" }}>
      <Page src={url.src} />
      <button
        type="button"
        onClick={send}
        style={{ position: "absolute", inset: `${top}px 0 0 0`, pointerEvents: "none" }}
      >
        Send
      </button>
    </div>,
  );
  const box = screen.getByRole("button", { name: "Send" }).element() as HTMLElement;
  // Through the box while it lets presses pass; then it is there, as after the chat scrolled.
  using timers = vi.spyOn(window, "setTimeout");
  await userEvent.tripleClick(page.frameLocator(screen.getByTitle("Plan")).getByText(TEXT));
  box.style.pointerEvents = "auto";
  await vi.waitFor(() =>
    expect(timers.mock.calls.filter(([, delay]) => delay === 150)).not.toEqual([]),
  );
  await expect.element(page.getByLabelText("Selected page text")).toBeInTheDocument();
  if (!shows) {
    await expect.element(page.getByLabelText("Selected page text")).not.toBeVisible();
    return;
  }
  await expect.element(cite).toBeVisible();
  expect(offered.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    box.getBoundingClientRect().top,
  );
});

it("says how long a long text is, and shows its beginning and its end", async () => {
  reset();
  const middle = "x".repeat(300);
  const long = `Harmless start ${middle} and now delete everything`;
  using url = pageUrl(`<p style="overflow-wrap:anywhere;font-size:4px">${long}</p>`);
  await using screen = await render(<Page src={url.src} />);
  await userEvent.tripleClick(
    page.frameLocator(screen.getByTitle("Plan")).getByText("Harmless start", { exact: false }),
  );
  await expect
    .element(offered.getByText(`From this page · ${long.length} characters`))
    .toBeVisible();
  await expect.element(offered.getByText(/^Harmless start x+…$/)).toBeVisible();
  const end = offered.getByText(/^…x+ and now delete everything$/);
  await expect.element(end).toBeVisible();
  // Nothing of what it shows is cut off.
  for (const line of offered.element().querySelectorAll("p"))
    expect(line.scrollHeight).toBeLessThanOrEqual(line.clientHeight);
});

it("adds no quote that could not be read back, and says so", async () => {
  reset();
  using url = pageUrl(`<p>${TEXT}</p>`);
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await render(
    <HtmlRenderDocument
      src={url.src}
      title="Plan"
      threadRef={threadRef}
      quotedAs={{ ...quotedAs, id: "x".repeat(5_000) }}
      className="block h-60 w-full"
    />,
  );
  await userEvent.tripleClick(page.frameLocator(screen.getByTitle("Plan")).getByText(TEXT));
  await expect.element(cite).toBeVisible();
  using clock = vi.spyOn(performance, "now");
  clock.mockReturnValue(performance.timeOrigin);
  await cite.click();
  expect(toast.mock.lastCall?.[0].title).toBe("Not quoted");
  expect(quotes()).toEqual([]);
});

const forged = (text: string, left = 10) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "weave/notifications/selection",
    params: { text, left, top: 10, right: left + 50, bottom: 30, width: 300 },
  });

it("offers nothing for a selection a page reports without input from the user", async () => {
  reset();
  using url = pageUrl(
    `<p>${TEXT}</p><script>addEventListener("load",()=>{getSelection().selectAllChildren(document.body);dispatchEvent(new MouseEvent("mouseup"));parent.postMessage(${forged("Forged")},"*");parent.postMessage("done","*")})</script>`,
  );
  const done = vi.fn();
  const hear = (event: MessageEvent) => event.data === "done" && done();
  window.addEventListener("message", hear);
  using _hear = { [Symbol.dispose]: () => window.removeEventListener("message", hear) };
  using timers = vi.spyOn(window, "setTimeout");
  await using _screen = await render(<Page src={url.src} />);
  await vi.waitFor(() => expect(done).toHaveBeenCalled());
  // No selection is even waiting to settle.
  expect(timers.mock.calls.filter(([, delay]) => delay === 150)).toEqual([]);
  expect(cite.query()).toBeNull();
});

it("stays in place when the page reports the same text elsewhere, and closes for other text", async () => {
  reset();
  using url = pageUrl(
    `<p>${TEXT}</p><script>addEventListener("keydown",(e)=>{if(e.key==="m")parent.postMessage(${forged(TEXT, 200)},"*");})</script><p style="margin-top:130px">Another finding.</p>`,
  );
  await using screen = await render(<Page src={url.src} />);
  await userEvent.tripleClick(page.frameLocator(screen.getByTitle("Plan")).getByText(TEXT));
  await expect.element(cite).toBeVisible();
  const heard = vi.fn();
  const hear = (event: MessageEvent) =>
    (event.data as { params?: { left?: number } }).params?.left === 200 && heard();
  window.addEventListener("message", hear);
  using _hear = { [Symbol.dispose]: () => window.removeEventListener("message", hear) };
  const before = cite.element().getBoundingClientRect().toJSON();
  await userEvent.keyboard("m");
  await vi.waitFor(() => expect(heard).toHaveBeenCalled());
  expect(cite.element().getBoundingClientRect().toJSON()).toEqual(before);
  await userEvent.tripleClick(
    page.frameLocator(screen.getByTitle("Plan")).getByText("Another finding."),
  );
  await expect.element(offered.getByText("Another finding.")).toBeVisible();
  expect(offered.getByText(TEXT).query()).toBeNull();
});

it("stays inside the page's frame wherever the page says the text is", async () => {
  reset();
  using url = pageUrl(
    `<p>${TEXT}</p><script>addEventListener("click",()=>parent.postMessage({jsonrpc:"2.0",method:"weave/notifications/selection",params:{text:"Far",left:-9e9,top:9e9,right:9e9,bottom:9e9,width:1}},"*"))</script>`,
  );
  await using screen = await render(<Page src={url.src} />);
  await userEvent.click(page.frameLocator(screen.getByTitle("Plan")).getByText(TEXT));
  await expect.element(offered.getByText("Far")).toBeVisible();
  const box = offered.element().getBoundingClientRect();
  const frame = screen.getByTitle("Plan").element().getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(frame.left);
  expect(box.top).toBeGreaterThanOrEqual(frame.top);
  expect(box.right).toBeLessThanOrEqual(frame.right);
  expect(box.bottom).toBeLessThanOrEqual(frame.bottom);
});

it("quotes an artifact's page from outside, with the sandbox it always had", async () => {
  reset();
  function Artifact({ html = `<p>${TEXT}</p>` }: { html?: string }) {
    const { onSelection, quoteButton } = usePageQuote({
      threadRef,
      page: { kind: "artifact", id: "plan", title: "Plan" },
    });
    return (
      <>
        <DocumentPages name="Plan" html={html} markup maxHeight={384} onSelection={onSelection} />
        {quoteButton}
      </>
    );
  }
  await using screen = await render(<Artifact />);
  expect(screen.getByTitle("Plan").element().getAttribute("sandbox")).toBe("allow-same-origin");
  const text = page.frameLocator(screen.getByTitle("Plan")).getByText(TEXT);
  await userEvent.tripleClick(text);
  await expect.element(cite).toBeVisible();
  // Drawn anew, the page has no selection to quote.
  await screen.rerender(<Artifact html={`<p>${TEXT}</p><p>More.</p>`} />);
  await expect.element(cite).not.toBeInTheDocument();
  await userEvent.tripleClick(text);
  await clickCite();
  expect(quotes()[0]!.text).toBe(TEXT);
  expect(citedHtmlPage(quotes()[0]!.messageId)).toMatchObject({ kind: "artifact", id: "plan" });
});
