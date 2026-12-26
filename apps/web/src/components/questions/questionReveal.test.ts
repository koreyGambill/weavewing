import { describe, expect, it, vi } from "vite-plus/test";

import { toastManager } from "../ui/toast";

import {
  parseAnswerReveal,
  revealApprovalInChat,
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
    expect(listener).toHaveBeenCalledWith("task:T2", expect.any(Function), true);
    expect(openChecklist).not.toHaveBeenCalled();
  });

  it("opens Checklist when the open chat does not have the card loaded", () => {
    const openChecklist = vi.fn();
    const unsubscribe = subscribeQuestionReveal("env-1:partial", () => false);
    revealTaskInChat("env-1:partial", "Weave", openChecklist);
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

describe("revealApprovalInChat", () => {
  it("waits for a card still on its way instead of saying it no longer waits", () => {
    using add = vi.spyOn(toastManager, "add");
    const unsubscribe = subscribeQuestionReveal("env-1:approval", () => false);
    revealApprovalInChat("env-1:approval", "request-1");
    unsubscribe();
    expect(add).not.toHaveBeenCalled();
    const arrived = vi.fn((_target: string, notFound: () => void) => {
      notFound();
      return true;
    });
    expect(servePendingQuestionReveal("env-1:approval", arrived)).toBe(true);
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({ title: "This approval is no longer waiting" }),
    );
  });
});

describe("revealQuestionInChat", () => {
  it("reports a queued missing question once when the opened timeline is ready", () => {
    using add = vi.spyOn(toastManager, "add");
    const key = "env-1:q-missing-in-tile";
    revealQuestionInChat(key, "Q92");
    expect(add).not.toHaveBeenCalled();
    expect(servePendingQuestionReveal(key, () => false)).toBe(false);
    expect(add).toHaveBeenCalledOnce();
    const late = vi.fn(() => true);
    expect(servePendingQuestionReveal(key, late)).toBe(false);
    expect(late).not.toHaveBeenCalled();
  });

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

  it("opens Questions when no chat is open for the thread and a fallback is provided", () => {
    const openQuestions = vi.fn();
    revealQuestionInChat("env-1:q-closed", "Q7", openQuestions);
    expect(openQuestions).toHaveBeenCalledOnce();
    const late = vi.fn(() => true);
    expect(servePendingQuestionReveal("env-1:q-closed", late)).toBe(false);
    expect(late).not.toHaveBeenCalled();
  });

  it("opens Questions instead of showing a toast when the open chat has no card for the question", () => {
    const add = vi.spyOn(toastManager, "add");
    const openQuestions = vi.fn();
    const unsubscribe = subscribeQuestionReveal("env-1:q-ported", () => false);
    revealQuestionInChat("env-1:q-ported", "Q7", openQuestions);
    unsubscribe();
    expect(openQuestions).toHaveBeenCalledOnce();
    expect(add).not.toHaveBeenCalled();
    add.mockRestore();
  });

  it("opens Questions only once when a search ends without finding the question", () => {
    const openQuestions = vi.fn();
    let notFound: (() => void) | undefined;
    const unsubscribe = subscribeQuestionReveal(
      "env-1:q-search-fallback",
      (_target, onNotFound) => {
        notFound = onNotFound;
        return true;
      },
    );
    revealQuestionInChat("env-1:q-search-fallback", "Q7", openQuestions);
    unsubscribe();
    expect(openQuestions).not.toHaveBeenCalled();
    notFound?.();
    notFound?.();
    expect(openQuestions).toHaveBeenCalledOnce();
  });
});

describe("parseAnswerReveal", () => {
  it("parses page, tracked-message and answer targets", () => {
    expect(parseAnswerReveal("page:att-1")).toEqual({ kind: "page", id: "att-1" });
    expect(parseAnswerReveal("tracked-message:msg-1")).toEqual({ kind: "message", id: "msg-1" });
    expect(parseAnswerReveal("answer:A2:3")).toEqual({ kind: "answer", id: "A2", n: 3 });
  });

  it("rejects page and tracked-message targets with an empty id", () => {
    expect(parseAnswerReveal("page:")).toBeNull();
    expect(parseAnswerReveal("tracked-message:")).toBeNull();
    expect(parseAnswerReveal("answer:A2:")).toBeNull();
  });
});
