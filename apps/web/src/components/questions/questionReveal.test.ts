import { describe, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../ui/toast";

import {
  revealQuestionInChat,
  revealTaskInChat,
  servePendingQuestionReveal,
  subscribeQuestionReveal,
} from "./questionReveal";

describe("revealTaskInChat", () => {
  it("opens Checklist when no chat is open for the thread, and leaves no request behind", () => {
    const openChecklist = vi.fn();
    revealTaskInChat("env-1:closed", "T1", openChecklist);
    expect(openChecklist).toHaveBeenCalledOnce();
    // A chat that opens later does not scroll to a card the user was already shown elsewhere.
    const late = vi.fn(() => true);
    expect(servePendingQuestionReveal("env-1:closed", late)).toBe(false);
    expect(late).not.toHaveBeenCalled();
  });

  it("scrolls an open chat to the card without opening Checklist", () => {
    const openChecklist = vi.fn();
    const listener = vi.fn((target: string) => target === "task:T2");
    const unsubscribe = subscribeQuestionReveal("env-1:open", listener);
    revealTaskInChat("env-1:open", "T2", openChecklist);
    unsubscribe();
    expect(listener).toHaveBeenCalledWith("task:T2", expect.any(Function));
    expect(openChecklist).not.toHaveBeenCalled();
  });

  it("opens Checklist when the open chat does not have the card loaded", () => {
    const openChecklist = vi.fn();
    const unsubscribe = subscribeQuestionReveal("env-1:partial", () => false);
    revealTaskInChat("env-1:partial", "T3", openChecklist);
    unsubscribe();
    expect(openChecklist).toHaveBeenCalledOnce();
  });

  it("opens Checklist only when a search the chat started ends without the card", () => {
    const openChecklist = vi.fn();
    let notFound: (() => void) | undefined;
    const unsubscribe = subscribeQuestionReveal("env-1:search", (_target, onNotFound) => {
      notFound = onNotFound;
      return true;
    });
    revealTaskInChat("env-1:search", "T4", openChecklist);
    unsubscribe();
    expect(openChecklist).not.toHaveBeenCalled();
    notFound?.();
    notFound?.();
    expect(openChecklist).toHaveBeenCalledOnce();
  });
});

describe("revealQuestionInChat", () => {
  it("reports the question missing only when the open chat can neither show nor search for it", () => {
    const add = vi.spyOn(toastManager, "add");
    const searching = subscribeQuestionReveal("env-1:q-search", () => true);
    revealQuestionInChat("env-1:q-search", "Q1");
    searching();
    expect(add).not.toHaveBeenCalled();

    const missing = subscribeQuestionReveal("env-1:q-missing", () => false);
    revealQuestionInChat("env-1:q-missing", "Q2");
    missing();
    expect(add).toHaveBeenCalledOnce();
    expect(add.mock.calls[0]?.[0]).toMatchObject({
      title: "Q2 is not in the loaded part of the chat",
    });
    add.mockRestore();
  });
});
