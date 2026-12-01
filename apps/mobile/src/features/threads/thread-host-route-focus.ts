import { createContext } from "react";

export const ThreadHostRouteFocus = createContext<{
  readonly isFocused: () => boolean;
  readonly addListener: (event: "blur", callback: () => void) => () => void;
} | null>(null);
