/** The choices about a thread row's look that are still open. Each is read in one place. */
export const ROW_LOOK: {
  /** The end of a detailed row's second line that its symbols stand at. */
  symbols: "left" | "right";
  /** How a compact row names its arc. */
  compactArc: "line" | "ring";
} = { symbols: "right", compactArc: "line" };
