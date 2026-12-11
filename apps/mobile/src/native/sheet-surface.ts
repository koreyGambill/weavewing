import { Platform } from "react-native";

export function formSheetDetents(initialDetent: number, androidExpandedDetent = 0.92) {
  // Duo moves the status bar above the sheet only at the maximum native detent.
  return [initialDetent, Platform.OS === "ios" ? 1 : androidExpandedDetent];
}

/** Only the expanded detent, so scrolling the sheet's content never resizes the sheet. */
export function fullHeightSheetDetents(androidExpandedDetent = 0.92) {
  return [Platform.OS === "ios" ? 1 : androidExpandedDetent];
}
