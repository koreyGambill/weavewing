import { EnvironmentId, ProjectId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  reply: null as unknown,
  projects: [] as unknown[],
}));
vi.mock(import("./threads"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadDetails: {} as never,
    environmentThreadShells: {
      threadShellAtom: () => Atom.make(null),
      threadRefsAtom: Atom.make([{ environmentId: "remote", threadId: "older-thread" }]),
    } as never,
  };
});
vi.mock(import("./orchestration"), () => ({
  orchestrationEnvironment: { threadLinkMetadata: () => state.reply } as never,
}));
vi.mock(import("./atom-registry"), () => ({ appAtomRegistry: {} as never }));
vi.mock(import("./projects"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentProjects: {
      projectsAtom: Atom.make(() => state.projects),
    } as never,
  };
});
vi.mock(import("./server"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentServerConfigsAtom: Atom.make(new Map()),
    serverEnvironment: {} as never,
  };
});
vi.mock(import("./preferences"), async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make(AsyncResult.initial()),
  };
});
vi.mock(import("./assets"), () => ({ projectFaviconUrlAtom: (() => null) as never }));
vi.mock(import("../native/ProjectChipIconImages"), () => ({
  projectGlyphImageAtom: (() => null) as never,
  projectGlyphKey: (() => "") as never,
}));

import { projectPresentationByRefAtom, resolveThreadLink } from "./entities";

function setup() {
  const reply = Atom.make<
    AsyncResult.AsyncResult<Record<string, { title: string; projectId: ProjectId | null }>, string>
  >(AsyncResult.initial());
  state.reply = reply;
  return { registry: AtomRegistry.make(), reply };
}

it("uses confirmed matches instead of provisional titles when resolving legacy links", () => {
  const { registry, reply } = setup();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const local: ScopedThreadRef = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("older-thread"),
  };
  const remote: ScopedThreadRef = { ...local, environmentId: EnvironmentId.make("remote") };
  const link = { environmentId: null, threadId: local.threadId };
  const resolve = () => resolveThreadLink(registry.get.bind(registry), link, local.environmentId);
  const release = registry.mount(reply);
  try {
    expect(resolve()).toEqual(remote);
    registry.set(reply, AsyncResult.failure(Cause.fail("offline")));
    expect(resolve()).toEqual(remote);
    expect(resolveThreadLink(registry.get.bind(registry), local, remote.environmentId)).toEqual(
      local,
    );
    registry.set(
      reply,
      AsyncResult.success({
        [local.threadId]: { title: "Thread", projectId: ProjectId.make("project") },
      }),
    );
    expect(resolve()).toEqual(local);
    registry.set(reply, AsyncResult.success({}));
    expect(resolve()).toEqual(remote);
  } finally {
    release();
  }
});

it("resolves shared cross-machine project labels via projectPresentationByRefAtom", () => {
  const macId = EnvironmentId.make("env-mac");
  const linuxId = EnvironmentId.make("env-linux");
  const repo = {
    canonicalKey: "github.com/example/weavewing",
    displayName: "example/weavewing",
    owner: "example",
    name: "weavewing",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/example/weavewing.git",
    },
  };
  state.projects = [
    {
      id: ProjectId.make("ww-mac"),
      environmentId: macId,
      title: "weavewing",
      workspaceRoot: "/Users/alex/code/weavewing",
      repositoryIdentity: repo,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: ProjectId.make("ww-linux"),
      environmentId: linuxId,
      title: "old-checkout-dir",
      workspaceRoot: "/home/dev/old-checkout-dir",
      repositoryIdentity: repo,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-10T00:00:00.000Z",
    },
  ];
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const byRef = registry.get(projectPresentationByRefAtom);
  expect(byRef.get(`${linuxId}:ww-linux`)?.label).toBe("weavewing");
  expect(byRef.get(`${macId}:ww-mac`)?.label).toBe("weavewing");
});
