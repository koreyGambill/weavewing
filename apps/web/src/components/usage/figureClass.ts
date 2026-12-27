import { cn } from "~/lib/utils";

/** Dims a figure while newer data for it is on the way. */
export function figureClass(loading: boolean) {
  return cn("transition-opacity", loading && "opacity-40 delay-150");
}
