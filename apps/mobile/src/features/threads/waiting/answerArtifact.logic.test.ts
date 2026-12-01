import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  ThreadWorkspaceError,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  answerArtifactView,
  artifactVersionNav,
  artifactVersionView,
} from "./answerArtifact.logic";

const version = { title: "Plan" };
const read = (overrides: Partial<Parameters<typeof answerArtifactView>[0]>) => ({
  data: null,
  failure: null,
  error: null,
  denied: false,
  ...overrides,
});

it.each([
  { name: "loading", input: read({}), kind: "loading" },
  { name: "ready", input: read({ data: version }), kind: "ready" },
  { name: "scope denied by the host", input: read({ denied: true }), kind: "denied" },
  {
    name: "authorization error from the server",
    input: read({
      error: "Not allowed",
      failure: new EnvironmentAuthorizationError({
        message: "Not allowed",
        requiredScope: AuthOrchestrationReadScope,
      }),
    }),
    kind: "denied",
  },
  {
    name: "missing artifact",
    input: read({
      error: "Artifact version not found.",
      failure: new ThreadWorkspaceError({
        code: "not_found",
        message: "Artifact version not found.",
      }),
    }),
    kind: "missing",
  },
  {
    name: "server without the method",
    input: read({
      error: "The environment request failed.",
      failure: "Unknown request tag: threadWorkspace.artifactRead",
    }),
    kind: "older-server",
  },
  {
    name: "storage failure",
    input: read({
      error: "Disk full",
      failure: new ThreadWorkspaceError({ code: "storage", message: "Disk full" }),
    }),
    kind: "failed",
  },
])("classifies a $name read", ({ input, kind }) => {
  expect(answerArtifactView(input).kind).toBe(kind);
});

it("treats a version other than the chosen one as missing that version", () => {
  const served = { data: { version: 5 }, failure: null, error: null, denied: false };
  expect(artifactVersionView(served, null).kind).toBe("ready");
  expect(artifactVersionView(served, 5).kind).toBe("ready");
  expect(artifactVersionView(served, 2).kind).toBe("missing");
});

it.each([
  { name: "unknown latest", chosen: null, latest: null, nav: null },
  { name: "single version", chosen: null, latest: 1, nav: null },
  {
    name: "latest of many",
    chosen: null,
    latest: 40,
    nav: { current: 40, latest: 40, isLatest: true, older: 39, newer: undefined },
  },
  {
    name: "one before latest",
    chosen: 39,
    latest: 40,
    nav: { current: 39, latest: 40, isLatest: false, older: 38, newer: null },
  },
  {
    name: "first version",
    chosen: 1,
    latest: 40,
    nav: { current: 1, latest: 40, isLatest: false, older: undefined, newer: 2 },
  },
])("steps through versions from the $name", ({ chosen, latest, nav }) => {
  expect(artifactVersionNav(chosen, latest)).toEqual(nav);
});
