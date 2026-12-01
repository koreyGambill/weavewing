import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type InputProps = {
  value: string;
  placeholder: string;
  editable: boolean;
  onChangeText: (text: string) => void;
};

const input = vi.hoisted(() => ({ current: null as InputProps | null }));

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: InputProps) => {
    input.current = props;
    return null;
  },
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("./SettingsSection", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

import { ThreadTitleInstructionsSettings } from "./ThreadTitleInstructionsSettings";

let root: Root;
let container: HTMLDivElement;
const onChange = vi.fn();

function render(
  value: string | null,
  disabled = false,
  savedValues = value === null ? ["A.", "B."] : [value],
) {
  act(() =>
    root.render(
      <ThreadTitleInstructionsSettings
        savedValues={savedValues}
        value={value}
        disabled={disabled}
        onChange={onChange}
      />,
    ),
  );
}

function field() {
  if (!input.current) throw new Error("Thread title instructions input not rendered");
  return input.current;
}

function button(label: string) {
  return [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
}

function type(text: string) {
  act(() => field().onChangeText(text));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  input.current = null;
  onChange.mockReset().mockResolvedValue(false);
});

afterEach(() => {
  act(() => root.unmount());
});

describe("ThreadTitleInstructionsSettings", () => {
  it("writes nothing until Save, then saves the trimmed text", () => {
    render("");
    type("  Lead with the ticket ID.  ");
    expect(onChange).not.toHaveBeenCalled();
    expect(button("Clear")).toBeUndefined();

    act(() => button("Save")!.click());

    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      threadTitleInstructions: "Lead with the ticket ID.",
    });
  });

  it("keeps Save disabled until the trimmed text differs from the saved value", () => {
    render("Keep it short.");
    expect(button("Save")!.disabled).toBe(true);

    type("Keep it short.  ");
    expect(button("Save")!.disabled).toBe(true);

    type("Keep it shorter.");
    expect(button("Save")!.disabled).toBe(false);
  });

  it("tells an empty value from a mixed one", () => {
    render("");
    expect(field().placeholder).not.toContain("Mixed");
    expect(button("Clear")).toBeUndefined();

    render(null);
    expect(field().value).toBe("");
    expect(field().placeholder).toContain("Mixed");
    expect(button("Clear")).toBeDefined();
  });

  it("never overwrites mixed targets with an untouched or emptied editor", () => {
    render(null);
    expect(button("Save")!.disabled).toBe(true);

    type("   ");
    expect(button("Save")!.disabled).toBe(true);

    type("Shared rule.");
    act(() => button("Save")!.click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ threadTitleInstructions: "Shared rule." });
  });

  it("retires a draft when a target changes and the selection stays mixed", () => {
    render(null);
    type("Draft.");
    render(null, false, ["A.", "Changed remotely."]);
    expect(field().value).toBe("");
    expect(button("Save")!.disabled).toBe(true);
  });

  it("preserves the submitted text after a partial save and retires it on an unexpected edit", async () => {
    render("Old.", false, ["Old.", "Old."]);
    type("New.");
    await act(() => button("Save")!.click());
    render(null, false, ["New.", "Old."]);
    expect(field().value).toBe("New.");
    expect(button("Save")!.disabled).toBe(false);
    render(null, false, ["New.", "Changed remotely."]);
    expect(field().value).toBe("");
    expect(button("Save")!.disabled).toBe(true);
  });

  it.each([true, false])(
    "keeps the next draft when a late save echo arrives (saved: %s)",
    async (saved) => {
      onChange.mockResolvedValueOnce(saved);
      render("Old.", false, ["Old.", "Old."]);
      type("New.");
      await act(async () => {
        button("Save")!.click();
      });

      type("Next.");
      if (saved) {
        render("New.", false, ["New.", "New."]);
      } else {
        render(null, false, ["New.", "Old."]);
      }

      expect(field().value).toBe("Next.");
      expect(button("Save")!.disabled).toBe(false);
    },
  );

  it("clears saved instructions with an empty value", () => {
    render("Keep it short.");
    act(() => button("Clear")!.click());

    expect(onChange).toHaveBeenCalledExactlyOnceWith({ threadTitleInstructions: "" });
  });

  it("locks the editor and its actions while disabled, keeping the draft", () => {
    render("Keep it short.");
    type("Draft.");
    render("Keep it short.", true);

    expect(field().editable).toBe(false);
    expect(field().value).toBe("Draft.");
    expect(button("Save")!.disabled).toBe(true);
    expect(button("Clear")!.disabled).toBe(true);
  });

  it("keeps a draft after a failed save and drops it once the saved value changes", () => {
    render("Old.");
    type("New.");
    act(() => button("Save")!.click());
    render("Old.");
    expect(field().value).toBe("New.");
    expect(button("Save")!.disabled).toBe(false);

    render("Changed elsewhere.");
    expect(field().value).toBe("Changed elsewhere.");
    expect(button("Save")!.disabled).toBe(true);

    render("Old.");
    expect(field().value).toBe("Old.");
    expect(button("Save")!.disabled).toBe(true);
  });
});
