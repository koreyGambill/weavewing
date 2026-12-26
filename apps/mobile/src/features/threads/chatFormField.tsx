import type { LegendListRef } from "@legendapp/list/react-native";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { Dimensions, type ViewInstance } from "react-native";
import { KeyboardController, KeyboardEvents } from "react-native-keyboard-controller";

interface ChatForms {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly onFocusChange: (focused: boolean) => void;
}

const ChatFormsContext = createContext<ChatForms | null>(null);

/** Room kept between a form's buttons and the keyboard. */
const ACTIONS_GAP = 12;
/** Moving between two fields blurs the first before the second takes focus. */
const BLUR_SETTLE_MS = 50;

/** Holds the chat whose cards have fields, and hears when one of them takes the keyboard. */
export function ChatFormsProvider(props: ChatForms & { readonly children: ReactNode }) {
  const { listRef, onFocusChange } = props;
  return <ChatFormsContext value={{ listRef, onFocusChange }}>{props.children}</ChatFormsContext>;
}

/**
 * For a form on a card in the chat: spread `field` on its inputs and `actions` on the row with its
 * buttons. While an input has focus the message box makes way, and the chat scrolls when the
 * keyboard would cover the buttons. `open` is whether the form shows: closing it takes the focused
 * input away without a blur. Outside a chat it does nothing.
 */
export function useChatFormField(open: boolean) {
  const forms = use(ChatFormsContext);
  const actionsRef = useRef<ViewInstance>(null);
  const focused = useRef(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const setFocused = (next: boolean) => {
    clearTimeout(blurTimer.current);
    if (focused.current === next) return;
    focused.current = next;
    forms?.onFocusChange(next);
  };
  const revealActions = () => {
    const keyboardHeight = KeyboardController.state().height;
    const list = forms?.listRef.current;
    if (!focused.current || keyboardHeight === 0 || !list) return;
    actionsRef.current?.measureInWindow((_x, y, _width, height) => {
      const hidden = y + height + ACTIONS_GAP - (Dimensions.get("window").height - keyboardHeight);
      if (hidden > 0)
        void list.scrollToOffset({ offset: list.getState().scroll + hidden, animated: true });
    });
  };
  const keyboardShown = useEffectEvent(revealActions);
  const formClosed = useEffectEvent(() => setFocused(false));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes to the native keyboard, and gives the message box back when the form closes with its input focused, which sends no blur
  useEffect(() => {
    if (!open) return;
    const shown = KeyboardEvents.addListener("keyboardDidShow", () => keyboardShown());
    return () => {
      shown.remove();
      formClosed();
    };
  }, [open]);

  return {
    field: {
      onFocus: () => setFocused(true),
      onBlur: () => {
        clearTimeout(blurTimer.current);
        blurTimer.current = setTimeout(() => setFocused(false), BLUR_SETTLE_MS);
      },
    },
    // A field that grows as it is written pushes the buttons down.
    actions: { ref: actionsRef, onLayout: () => revealActions() },
  };
}

export type ChatFormField = ReturnType<typeof useChatFormField>;
