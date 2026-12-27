import { useWindowDimensions } from "react-native";

/**
 * Whether the text is at one of the accessibility sizes, where words side by side break into
 * syllables, so a row stacks its parts instead.
 */
export function useLargeText() {
  return useWindowDimensions().fontScale >= 1.5;
}
