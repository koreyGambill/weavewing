import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// Load ChatView before the test timeout starts.
import "~/components/ChatView";
import { dispatchCommandPalette } from "~/commandPaletteStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { isMacPlatform } from "~/lib/utils";
import {
  PROMPT_STASH_STORAGE_KEY,
  usePromptStashStore,
  writePromptStashStorageForTest,
} from "~/promptStashStore";
import { removeLocalStorageItem } from "~/hooks/useLocalStorage";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { dropThreadContext } from "./threadContextDrag";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

async function openTwoChats(name: string) {
  await page.viewport(1400, 800);
  const first = threadWithHistory(`${name}-first`, 1);
  const second = threadWithHistory(`${name}-second`, 1);
  const environment = installFakeEnvironment([first, second], {
    acceptCommands: true,
    scheduledMessages: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  const screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const editors = screen.getByTestId("composer-editor");
  await expect.element(editors).toBeVisible();
  const tile = document.querySelector("[data-tile-content]")!.getBoundingClientRect();
  dropThreadContext({ x: tile.right - 20, y: tile.top + tile.height / 3 }, [
    { environmentId: ENVIRONMENT_ID, threadId: second.id, title: "Second" },
  ]);
  await expect.poll(() => editors.elements().length).toBe(2);
  const inSecond = (element: Element) => element.closest("[data-related-thread-pane]") !== null;
  const [secondEditor, mainEditor] = editors
    .elements()
    .toSorted((left, right) => Number(inSecond(right)) - Number(inSecond(left)));
  return {
    main: mainEditor as HTMLElement,
    second: secondEditor as HTMLElement,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

const tileOf = (editor: Element) => editor.closest<HTMLElement>("[data-tile-content]")!;

it("opens Send later with Alt+Shift+Enter in the chat being written in", async () => {
  await using chats = await openTwoChats("send-later");
  const menu = page.getByRole("menu", { name: "Send later" });
  for (const editor of [chats.main, chats.second]) {
    await userEvent.click(editor);
    await userEvent.keyboard("Ask again{Alt>}{Shift>}{Enter}{/Shift}{/Alt}");
    await expect.element(menu).toBeVisible();
    const box = menu.element().getBoundingClientRect();
    const own = tileOf(editor).getBoundingClientRect();
    expect(box.left + box.width / 2).toBeGreaterThan(own.left);
    expect(box.left + box.width / 2).toBeLessThan(own.right);
    expect(editor.textContent).toBe("Ask again");
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
  }

  // Outside a message box the keys belong to whatever has the focus.
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.keyboard("{Alt>}{Shift>}{Enter}{/Shift}{/Alt}");
  await expect.element(menu).not.toBeInTheDocument();
});

it.each([
  { opened: "its shortcut", closed: "Escape" },
  { opened: "its shortcut", closed: "a click outside" },
  { opened: "its shortcut", closed: "a preset" },
  { opened: "its shortcut", closed: "a typed time" },
  { opened: "its shortcut", closed: "a chosen date" },
  { opened: "its shortcut", closed: "Escape in the date field" },
  { opened: "Shift+click on Send", closed: "Escape" },
] as const)(
  "returns the keyboard to its own chat when Send later, opened with $opened, closes with $closed",
  async ({ opened, closed }) => {
    await using chats = await openTwoChats(`send-later-${opened}-${closed}`.replaceAll(/\W/g, "-"));
    const menu = page.getByRole("menu", { name: "Send later" });
    const dateField = page.getByLabelText("Send at", { exact: true });
    for (const editor of [chats.second, chats.main]) {
      await userEvent.click(editor);
      await userEvent.keyboard("Ask again");
      if (opened === "its shortcut")
        await userEvent.keyboard("{Alt>}{Shift>}{Enter}{/Shift}{/Alt}");
      else
        editor
          .closest("form")!
          .querySelector('button[type="submit"]')!
          .dispatchEvent(
            new MouseEvent("click", { shiftKey: true, bubbles: true, cancelable: true }),
          );
      await expect.element(menu).toBeVisible();
      if (closed === "a click outside")
        await userEvent.click(document.documentElement, { position: { x: 700, y: 8 } });
      else if (closed === "a preset") await userEvent.keyboard("{ArrowDown}{Enter}");
      else if (closed === "a typed time") await userEvent.keyboard("45m{Enter}");
      else if (closed === "Escape") await userEvent.keyboard("{Escape}");
      else {
        await userEvent.keyboard("{ArrowDown}{End}{Enter}");
        await expect.element(dateField).toHaveFocus();
        if (closed === "a chosen date") {
          await userEvent.fill(dateField, "2099-01-01T09:00");
          await userEvent.keyboard("{Enter}");
        } else await userEvent.keyboard("{Escape}");
      }
      await expect.element(menu).not.toBeInTheDocument();
      await expect.poll(() => document.activeElement).toBe(editor);
    }
  },
);

it("opens Send later from the command palette in the active chat", async () => {
  await using chats = await openTwoChats("send-later-palette");
  const menu = page.getByRole("menu", { name: "Send later" });
  for (const editor of [chats.main, chats.second]) {
    await userEvent.click(editor);
    await userEvent.keyboard("Ask again");
    act(() => dispatchCommandPalette({ _tag: "SetOpen", open: true }));
    await expect.poll(() => document.activeElement?.tagName).toBe("INPUT");
    await userEvent.keyboard(">Send later");
    await expect.element(page.getByRole("option", { name: "Send later" }).first()).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(menu).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(editor);
  }
});

it.each(["main", "second"] as const)(
  "stashes, picks a model and pastes in the %s chat with the keyboard, else in the active tile",
  async (name) => {
    using _stash = {
      [Symbol.dispose]: () => {
        writePromptStashStorageForTest("");
        removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
      },
    };
    await using chats = await openTwoChats(`own-keys-${name}`);
    const editor = chats[name];
    const other = chats[name === "main" ? "second" : "main"];
    const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const stashed = () => usePromptStashStore.getState().entries.map(({ prompt }) => prompt);
    const pickerOpen = (box: Element) =>
      box.closest("form")!.querySelector('button[aria-expanded="true"]') !== null;
    await userEvent.click(other);
    await userEvent.keyboard("Other");

    for (const [draft, focus] of [
      ["Box", () => editor.focus()],
      ["Tile", () => tileOf(editor).focus()],
      [
        "None",
        () => {
          editor.focus();
          editor.blur();
        },
      ],
    ] as const) {
      await userEvent.click(editor);
      await userEvent.keyboard(draft);
      focus();
      await userEvent.keyboard(`{${mod}>}s{/${mod}}`);
      await expect.poll(stashed).toContain(draft);
      await expect.poll(() => editor.textContent).toBe("");

      focus();
      await userEvent.keyboard(`{${mod}>}{Shift>}m{/Shift}{/${mod}}`);
      await expect
        .poll(() => [pickerOpen(editor), pickerOpen(other)], { message: draft })
        .toEqual([true, false]);
      await userEvent.keyboard("{Escape}");
      await expect.poll(() => pickerOpen(editor)).toBe(false);
    }

    const paste = async (target: Element) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "Pasted");
      target.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
      await expect.poll(() => editor.textContent).toContain("Pasted");
      expect(other.textContent).toBe("Other");
      await userEvent.click(editor);
      await userEvent.keyboard(`{${mod}>}s{/${mod}}`);
      await expect.poll(() => editor.textContent).toBe("");
    };
    tileOf(editor).focus();
    await paste(tileOf(editor));
    editor.blur();
    await paste(document.body);
  },
);

it("stashes the draft of a maximized chat, not of the one it hides", async () => {
  using _stash = {
    [Symbol.dispose]: () => {
      writePromptStashStorageForTest("");
      removeLocalStorageItem(PROMPT_STASH_STORAGE_KEY);
    },
  };
  await using chats = await openTwoChats("maximized");
  const mod = isMacPlatform(navigator.platform) ? "Meta" : "Control";
  await userEvent.click(chats.main);
  await userEvent.keyboard("Hidden");
  await userEvent.click(chats.second);
  await userEvent.keyboard("Shown");
  await page.getByRole("button", { name: "Maximize tile" }).last().click();
  await expect.poll(() => tileOf(chats.main).hidden).toBe(true);
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard(`{${mod}>}s{/${mod}}`);
  await expect
    .poll(() => usePromptStashStore.getState().entries.map(({ prompt }) => prompt))
    .toEqual(["Shown"]);
  expect(chats.main.textContent).toBe("Hidden");
});
