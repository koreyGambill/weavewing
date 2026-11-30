import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
  ThreadWorkspaceError,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { answerArtifactView } from "./answerArtifact.logic";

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
