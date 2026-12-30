import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { requestQuestionReveal } from "./questionReveal";
import { useQuestionReveal } from "./useQuestionReveal";

it("holds a jump until the list is laid out, then makes it once", async () => {
  const reveal = vi.fn((_target: string) => true);
  const notFound = vi.fn();
  function Timeline({ rows, ready }: { rows: number | null; ready: boolean }) {
    useQuestionReveal("env-1:thread-ready", rows, ready, reveal);
    return null;
  }
  // router: false because the hook never navigates.
  await using screen = await render(<Timeline rows={null} ready={false} />, { router: false });
  expect(requestQuestionReveal("env-1:thread-ready", "Q2", notFound, false)).toBe("pending");
  // The rows are there, but a scroll now would be lost.
  await screen.rerender(<Timeline rows={3} ready={false} />);
  expect(reveal).not.toHaveBeenCalled();
  await screen.rerender(<Timeline rows={3} ready />);
  expect(reveal).toHaveBeenCalledOnce();
  expect(reveal.mock.lastCall![0]).toBe("Q2");
  await screen.rerender(<Timeline rows={4} ready />);
  expect(reveal).toHaveBeenCalledOnce();
  expect(notFound).not.toHaveBeenCalled();
});
