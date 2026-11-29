import { createContext } from "react";
import type { usePanGesture } from "react-native-gesture-handler";

export const ChatEdgeSwipeGesture = createContext<ReturnType<typeof usePanGesture> | undefined>(
  undefined,
);
