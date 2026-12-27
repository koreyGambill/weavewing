import type { SidebarThreadStatus } from "./components/Sidebar.logic";
import {
  pendingApprovalElementId,
  threadQuestionElementId,
  threadTaskElementId,
} from "./components/questions/questionReveal";

/** How long the chat may take to draw a card and scroll to it before the notice comes anyway. */
const ATTENTION_CARD_WAIT_MS = 1_500;
const LOOK_AGAIN_MS = 50;

/** Finds, inside a thread's tile, the card that tells the user what the thread needs. */
export function attentionCardSelector(input: {
  readonly status: SidebarThreadStatus;
  readonly requestId: string | undefined;
  readonly runId: string | undefined;
  readonly asked: { readonly kind: string; readonly ref: string } | null;
}): string | null {
  const byId = (id: string) => `[id="${CSS.escape(id)}"]`;
  if (input.asked !== null)
    return byId(
      input.asked.kind === "question"
        ? threadQuestionElementId(input.asked.ref)
        : threadTaskElementId(input.asked.ref),
    );
  switch (input.status) {
    case "approval":
      return input.requestId === undefined ? null : byId(pendingApprovalElementId(input.requestId));
    case "input":
      return "[data-pending-user-input-toggle]";
    case "failed":
    case "limited":
      return input.runId === undefined
        ? "[data-thread-error-banner]"
        : `[data-thread-error-banner], [data-failed-run="${CSS.escape(input.runId)}"]`;
    default:
      return null;
  }
}

/** Whether the user can see most of `card`: not scrolled away, cut off or under something else. */
function isSeen(card: Element): boolean {
  const { left, top, width, height } = card.getBoundingClientRect();
  if (width === 0 || height === 0) return false;
  const seen = [0.2, 0.5, 0.8].filter((part) => {
    const hit = document.elementFromPoint(left + width / 2, top + height * part);
    return hit !== null && card.contains(hit);
  });
  return seen.length >= 2;
}

/** Resolves true as soon as the card is seen in the tile, and false when it does not get there. */
export async function attentionCardSeen(tabId: string, selector: string): Promise<boolean> {
  const cards = `[data-tile-content="${CSS.escape(tabId)}"] :is(${selector})`;
  const until = performance.now() + ATTENTION_CARD_WAIT_MS;
  while (true) {
    if ([...document.querySelectorAll(cards)].some(isSeen)) return true;
    if (performance.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
  }
}
