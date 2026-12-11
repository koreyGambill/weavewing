import { RegistryContext } from "@effect/atom-react";
import { resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";
import { EnvironmentId, ProjectId, ThreadId } from "@weave/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { ThreadContextChip } from "./ThreadContextChip";

const state = vi.hoisted(() => ({ shell: null as unknown, reply: null as unknown }));
vi.mock(import("../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useQuietThreadShell: (() => state.shell) as never,
  useProject: (ref: { projectId: string } | null) =>
    ref?.projectId === "essay-project" ? ({ title: "Essays" } as never) : null,
}));
vi.mock(import("./ProjectFavicon"), async (importOriginal) => ({
  ...(await importOriginal()),
  ProjectFavicon: () => (
    <span role="img" aria-label="Essays project icon">
      P
    </span>
  ),
}));
vi.mock(import("../state/orchestration"), async (importOriginal) => ({
  ...(await importOriginal()),
  orchestrationEnvironment: { threadLinkMetadata: () => state.reply } as never,
}));

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("dragged-thread");
const projectId = ProjectId.make("essay-project");

function setup(shell: { glyphSeed: number } | null) {
  state.shell = shell && {
    environmentId,
    id: threadId,
    title: "Dragged thread",
    projectId,
    glyphSeed: shell.glyphSeed,
  };
  state.reply = Atom.make(
    AsyncResult.success({ [threadId]: { title: "Dragged thread", projectId } }),
  );
  return AtomRegistry.make();
}

it.each([
  { shell: { glyphSeed: 7 }, icon: "symbol" },
  { shell: null, icon: "project" },
])(
  "shows a thread chip's own symbol when the thread is loaded and its project otherwise, %j",
  async ({ shell, icon }) => {
    const registry = setup(shell);
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext value={registry}>
        <ThreadContextChip record={{ environmentId, threadId, title: "Dragged thread" }} />
      </RegistryContext>,
    );
    const glyph = resolveThreadGlyph(threadId, 7);
    const symbol = screen.getByRole("img", { name: `${glyph.colorName} ${glyph.name}` });
    const project = screen.getByRole("img", { name: "Essays project icon" });
    await expect
      .element(screen.getByRole("link", { name: "Thread, Dragged thread" }))
      .toBeVisible();
    await expect.element(icon === "symbol" ? symbol : project).toBeVisible();
    await expect.element(icon === "symbol" ? project : symbol).not.toBeInTheDocument();
  },
);
