import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { MarkdownCodeBlock } from "./MarkdownCodeBlock";
import { MarkdownTable } from "./MarkdownTable";

// Insecure origins (a LAN or tailnet address over plain http) have no async clipboard.
function withoutAsyncClipboard() {
  const original = Object.getOwnPropertyDescriptor(Navigator.prototype, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  const execCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);
  return {
    execCommand,
    [Symbol.dispose]() {
      execCommand.mockRestore();
      Reflect.deleteProperty(navigator, "clipboard");
      if (original) Object.defineProperty(Navigator.prototype, "clipboard", original);
    },
  };
}

it("scrolls a wide table in a narrow chat instead of breaking its cells into many lines", async () => {
  const cells = ["Checkout", "The second rounding step was removed", "Low", "alex"];
  const table = (columns: ReadonlyArray<string>) => (
    <MarkdownTable copy={false}>
      <tbody>
        <tr>
          {columns.map((cell) => (
            <td key={cell}>{cell}</td>
          ))}
        </tr>
      </tbody>
    </MarkdownTable>
  );
  await using screen = await render(
    <div data-testid="chat" className="@container/chat-canvas">
      <div className="chat-markdown">
        {table([...cells, "Customers saw a difference of one cent", "Watch the first invoices"])}
        {table(["Orders", "Twelve orders came in since Monday morning"])}
      </div>
    </div>,
    { router: false },
  );
  const chat = screen.getByTestId("chat").element() as HTMLElement;
  const [wide, small] = [...chat.querySelectorAll("table")];
  const lines = (element: HTMLElement) =>
    Math.max(
      ...[...element.querySelectorAll("td")].map((cell) => {
        const text = document.createRange();
        text.selectNodeContents(cell);
        return new Set([...text.getClientRects()].map((line) => Math.round(line.top))).size;
      }),
    );

  chat.style.width = "358px";
  expect(lines(wide!)).toBeLessThanOrEqual(2);
  expect(wide!.offsetWidth).toBeGreaterThan(chat.offsetWidth);
  // Only the table scrolls; the chat around it keeps its width.
  expect(chat.scrollWidth).toBe(chat.offsetWidth);
  expect(small!.offsetWidth).toBe(chat.offsetWidth);

  chat.style.width = "704px";
  expect(wide!.offsetWidth).toBe(chat.offsetWidth);
});

describe("markdown copy without the async clipboard", () => {
  it("copies a code block through the execCommand fallback", async () => {
    await using screen = await render(
      <MarkdownCodeBlock
        code="echo hi"
        language="sh"
        fenceTitle={null}
        theme="light"
        isStreaming={false}
      >
        <pre>
          <code>echo hi</code>
        </pre>
      </MarkdownCodeBlock>,
      // The block renders no links and reads no route.
      { router: false },
    );
    using clipboard = withoutAsyncClipboard();

    await userEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(clipboard.execCommand).toHaveBeenCalledWith("copy");
  });

  it("copies a table through the execCommand fallback", async () => {
    await using screen = await render(
      <MarkdownTable>
        <thead>
          <tr>
            <th>Name</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Ada</td>
          </tr>
        </tbody>
      </MarkdownTable>,
      // The table renders no links and reads no route.
      { router: false },
    );
    using clipboard = withoutAsyncClipboard();

    await userEvent.click(screen.getByRole("button", { name: "Copy table" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Copy as Markdown" }));
    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(clipboard.execCommand).toHaveBeenCalledWith("copy");
  });
});
