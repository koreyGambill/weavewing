import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { isMacPlatform } from "~/lib/utils";
import { installInputLineEditing } from "./lineEditing";

it("lets Ctrl+Backspace delete one word and keeps native undo", async () => {
  installInputLineEditing();
  const field = document.createElement("textarea");
  document.body.append(field);
  await using _field = { [Symbol.asyncDispose]: async () => field.remove() };
  field.focus();
  await userEvent.keyboard("first line");
  const mac = isMacPlatform(navigator.platform);
  const undo = mac ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}";
  await userEvent.keyboard(mac ? "{Alt>}{Backspace}{/Alt}" : "{Control>}{Backspace}{/Control}");
  expect(field.value).toBe("first ");
  await userEvent.keyboard(undo);
  expect(field.value).toBe("first line");

  // The remaining line shortcut must share the field's undo stack too.
  const caret = mac ? field.value.length : 0;
  field.setSelectionRange(caret, caret);
  await userEvent.keyboard(mac ? "{Meta>}{Backspace}{/Meta}" : "{Control>}{Delete}{/Control}");
  expect(field.value).toBe("");
  await userEvent.keyboard(undo);
  expect(field.value).toBe("first line");
});
