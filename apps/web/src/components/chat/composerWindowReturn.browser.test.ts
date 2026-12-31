import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { fakeTimers } from "../../../test/render";
import { refocusComposerOnWindowReturn } from "./composerWindowReturn";

/** A message box, a button and a search field, with a clock that only the test moves. */
function setUp() {
  const timers = fakeTimers();
  const page = document.createElement("div");
  page.innerHTML =
    '<div contenteditable="true" role="textbox">Half</div><button>Pin</button><input aria-label="Search">';
  document.body.append(page);
  const box = page.querySelector("div")!;
  const button = page.querySelector("button")!;
  const pressed = vi.fn();
  button.addEventListener("click", pressed);
  const stop = refocusComposerOnWindowReturn(() => {
    box.focus();
    getSelection()!.selectAllChildren(box);
    getSelection()!.collapseToEnd();
  });
  return {
    box,
    button,
    search: page.querySelector("input")!,
    pressed,
    /** Only the keyboard makes focus visible. */
    async tabToButton() {
      box.focus();
      await userEvent.tab();
      expect(document.activeElement).toBe(button);
    },
    [Symbol.dispose]: () => {
      stop();
      page.remove();
      timers[Symbol.dispose]();
    },
  };
}

const comeBack = () => window.dispatchEvent(new Event("focus"));
/**
 * Comes back right before a press or with its first key, before the two frames are over. The clock runs a little before
 * each click or key of `userEvent`, but not between the keys of one call.
 */
const comeBackWith = (type: "pointermove" | "keydown") =>
  window.addEventListener(type, comeBack, { once: true, capture: true });
/** Longer than the two frames after which the message box takes the keyboard. */
const waitTwoFrames = () => vi.advanceTimersByTime(100);
it("leaves the keyboard on a button reached with it, so Enter presses it", async () => {
  using page = setUp();
  const { box, button, pressed, tabToButton } = page;
  await tabToButton();
  comeBack();
  waitTwoFrames();
  expect(document.activeElement).toBe(button);
  await userEvent.keyboard("{Enter}");
  expect(pressed).toHaveBeenCalledOnce();
  // What is typed after that is the button's own affair again.
  await userEvent.keyboard("x");
  expect(box.textContent).toBe("Half");
});

it("puts a word typed after a while into the message, from its first letter", async () => {
  using page = setUp();
  const { box, pressed, tabToButton } = page;
  await tabToButton();
  comeBack();
  waitTwoFrames();
  await userEvent.keyboard("{Shift>}A{/Shift}nd so");
  expect(box.textContent).toBe("HalfAnd so");
  expect(pressed).not.toHaveBeenCalled();
});

it("puts a word typed at once into the message, from its first letter", async () => {
  using page = setUp();
  const { box, button } = page;
  await userEvent.click(button);
  comeBackWith("keydown");
  await userEvent.keyboard("{Shift>}A{/Shift}nd so");
  expect(box.textContent).toBe("HalfAnd so");
});

it("puts a paste into the message", async () => {
  using page = setUp();
  const { box, tabToButton } = page;
  await tabToButton();
  comeBack();
  waitTwoFrames();
  await userEvent.keyboard("{Control>}v{/Control}");
  expect(document.activeElement).toBe(box);
});

it("gives the caret to the message box after a click on a button to come back", async () => {
  using page = setUp();
  const { box, button } = page;
  comeBackWith("pointermove");
  await userEvent.click(button);
  expect(document.activeElement).toBe(button);
  waitTwoFrames();
  expect(document.activeElement).toBe(box);
});

it("does so too where a clicked button was left, after the keys that switch windows", async () => {
  using page = setUp();
  const { box, button } = page;
  await userEvent.click(button);
  await userEvent.keyboard("{Alt}");
  comeBack();
  waitTwoFrames();
  expect(document.activeElement).toBe(box);
});

it("does not come after a key the user pressed meanwhile", async () => {
  using page = setUp();
  const { button, pressed } = page;
  await userEvent.click(button);
  pressed.mockReset();
  comeBackWith("keydown");
  await userEvent.keyboard("{Shift}{Enter}");
  expect(pressed).toHaveBeenCalledOnce();
  waitTwoFrames();
  expect(document.activeElement).toBe(button);
});

it("does not take the keyboard from an open menu whose button still has it", async () => {
  using page = setUp();
  const { button } = page;
  const menu = document.createElement("div");
  menu.dataset.slot = "menu-popup";
  menu.dataset.open = "";
  document.body.append(menu);
  using _menu = { [Symbol.dispose]: () => menu.remove() };
  comeBackWith("pointermove");
  await userEvent.click(button);
  waitTwoFrames();
  expect(document.activeElement).toBe(button);
});

it("leaves a word typed into another field there", async () => {
  using page = setUp();
  const { box, search } = page;
  comeBack();
  search.focus();
  waitTwoFrames();
  await userEvent.keyboard("abc");
  expect(search.value).toBe("abc");
  expect(box.textContent).toBe("Half");
});
