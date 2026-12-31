import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { GhosttyTerminalSurface } from "~/terminal/ghostty/surface";
import { render } from "../../test/render";
import { installMiddleClickPasteGuard } from "./middleClickPaste";

const COLOR = { red: 0, green: 0, blue: 0 } as never;
const field = (name: string) => page.getByRole("textbox", { name });

/** A tab that leaves the focus where it is, beside a field and a real terminal. */
async function openPage() {
  await using stack = new AsyncDisposableStack();
  stack.defer(installMiddleClickPasteGuard(window));
  const pasted = vi.fn();
  stack.use(
    await render(
      <>
        <textarea aria-label="Selected before" defaultValue={"echo one\necho two\n"} />
        <button
          type="button"
          onMouseDown={(event) => {
            if (event.button === 1) event.preventDefault();
          }}
        >
          Tab
        </button>
        <textarea aria-label="Message" />
        <div data-server-browser-surface="page">
          <button type="button" onMouseDown={(event) => event.preventDefault()}>
            Remote page
          </button>
          <textarea
            aria-label="Remote input"
            onPaste={(event) => pasted(event.clipboardData.getData("text/plain"))}
          />
        </div>
        <div data-testid="terminal" className="relative h-60 w-120" />
      </>,
    ),
  );
  const sent: string[] = [];
  const terminal = await GhosttyTerminalSurface.create(
    page.getByTestId("terminal").element() as HTMLElement,
    {
      theme: { background: COLOR, foreground: COLOR, cursor: COLOR },
      onData: (data) => sent.push(data),
      onBinary: () => {},
      onReply: () => {},
      onResize: () => {},
      onSelectionChange: () => {},
      beforeKey: () => true,
      onLinkActivate: () => {},
    },
  );
  stack.defer(() => terminal.dispose());
  await field("Selected before").click();
  await userEvent.keyboard("{Control>}a{/Control}");
  return {
    stack: stack.move(),
    terminal,
    sent,
    pasted,
    middleClick: (name: string) => page.getByRole("button", { name }).click({ button: "middle" }),
  };
}

it("runs nothing in a terminal when a middle click lands on a tab", async () => {
  const { stack, terminal, sent, middleClick } = await openPage();
  await using _page = stack;
  terminal.focus();
  await middleClick("Tab");
  await userEvent.keyboard("x");
  await vi.waitFor(() => expect(sent.join("")).toContain("x"));
  expect(sent.join("")).toBe("x");
});

it("leaves the message alone on a tab, and still pastes into the field that is clicked", async () => {
  const { stack, middleClick } = await openPage();
  await using _page = stack;
  await field("Message").click();
  await middleClick("Tab");
  await userEvent.keyboard("x");
  await expect.element(field("Message")).toHaveValue("x");
  await field("Message").click({ button: "middle" });
  await expect.element(field("Message")).toHaveValue(expect.stringContaining("echo two"));
});

it("leaves a paste to a page that hands it on itself", async () => {
  const { stack, pasted, middleClick } = await openPage();
  await using _page = stack;
  await field("Remote input").click();
  await middleClick("Remote page");
  await vi.waitFor(() => expect(pasted).toHaveBeenCalledWith("echo one\necho two\n"));
});
