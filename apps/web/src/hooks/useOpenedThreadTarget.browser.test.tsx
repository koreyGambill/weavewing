import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { threadRouteTargetKey, type ThreadRouteTarget } from "../threadRoutes";
import { useOpenedThreadTarget } from "./useOpenedThreadTarget";

const server = (threadId: string): ThreadRouteTarget => ({
  kind: "server",
  threadRef: scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make(threadId)),
});
const draft: ThreadRouteTarget = { kind: "draft", draftId: DraftId.make("draft-1") };

/** Holds every frame until `paint`, so a test sees what the first frame shows. */
function setup() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(nextId, callback);
    return nextId++;
  });
  const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  const mounted: Array<string | null> = [];
  function Probe({ target }: { target: ThreadRouteTarget | null }) {
    const { openedTarget, openingRef } = useOpenedThreadTarget(target);
    const opened = openedTarget?.kind === "server" ? openedTarget.threadRef.threadId : null;
    return (
      <>
        <output
          aria-label="mounted"
          ref={() => {
            mounted.push(threadRouteTargetKey(openedTarget));
          }}
        >
          {openedTarget?.kind === "draft" ? openedTarget.draftId : (opened ?? "none")}
        </output>
        <output aria-label="opening">{openingRef?.threadId ?? "none"}</output>
      </>
    );
  }
  return {
    Probe,
    mounted,
    paint: () => {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(0);
    },
    [Symbol.dispose]: () => {
      request.mockRestore();
      cancel.mockRestore();
    },
  };
}

describe("useOpenedThreadTarget", () => {
  it("names the clicked thread at once and mounts it after that frame paints", async () => {
    using page = setup();
    await using screen = await render(<page.Probe target={server("a")} />);
    const mounted = screen.getByLabelText("mounted");
    const opening = screen.getByLabelText("opening");
    await expect.element(mounted).toHaveTextContent("a");
    await expect.element(opening).toHaveTextContent("none");

    await screen.rerender(<page.Probe target={server("b")} />);
    await expect.element(opening).toHaveTextContent("b");
    await expect.element(mounted).toHaveTextContent("a");

    page.paint();
    await expect.element(mounted).toHaveTextContent("b");
    await expect.element(opening).toHaveTextContent("none");
  });

  it("mounts only the last of several quick clicks", async () => {
    using page = setup();
    await using screen = await render(<page.Probe target={server("a")} />);

    await screen.rerender(<page.Probe target={server("b")} />);
    await screen.rerender(<page.Probe target={server("c")} />);
    await expect.element(screen.getByLabelText("opening")).toHaveTextContent("c");
    page.paint();

    await expect.element(screen.getByLabelText("mounted")).toHaveTextContent("c");
    expect(page.mounted).not.toContain(threadRouteTargetKey(server("b")));
  });

  it("goes back to the thread still on screen without covering it", async () => {
    using page = setup();
    await using screen = await render(<page.Probe target={server("a")} />);

    await screen.rerender(<page.Probe target={server("b")} />);
    await screen.rerender(<page.Probe target={server("a")} />);

    await expect.element(screen.getByLabelText("opening")).toHaveTextContent("none");
    page.paint();
    await expect.element(screen.getByLabelText("mounted")).toHaveTextContent("a");
    expect(page.mounted).not.toContain(threadRouteTargetKey(server("b")));
  });

  it("keeps a sent draft on screen when its thread takes over the route", async () => {
    using page = setup();
    await using screen = await render(<page.Probe target={draft} />);
    const target = server("promoted");
    if (target.kind !== "server") return;
    await act(() =>
      useComposerDraftStore.setState({
        promotedDraftRedirects: { "draft-1": target.threadRef },
      }),
    );
    using _store = {
      [Symbol.dispose]: () => useComposerDraftStore.setState({ promotedDraftRedirects: {} }),
    };

    await screen.rerender(<page.Probe target={target} />);

    await expect.element(screen.getByLabelText("mounted")).toHaveTextContent("promoted");
    await expect.element(screen.getByLabelText("opening")).toHaveTextContent("none");
  });
});
