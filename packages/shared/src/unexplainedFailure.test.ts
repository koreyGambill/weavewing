import {
  ProviderDriverKind,
  ProviderInstanceId,
  type OrchestrationV2ProviderFailure,
  type ServerProvider,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { threadFailure } from "./orchestrationV2ThreadError.ts";
import { failureLine, unexplainedFailureHelp } from "./unexplainedFailure.ts";

const FAILED_AT = "2026-12-28T12:00:00.000Z";
const LATER = "2026-12-28T12:00:05.000Z";
const claude = (overrides: Partial<ServerProvider>): ServerProvider => ({
  driver: ProviderDriverKind.make("claudeAgent"),
  instanceId: ProviderInstanceId.make("claude-work"),
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  version: null,
  checkedAt: LATER,
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});
const item = (agentHasMessage = true, saw: "stopped" | "internal" = "stopped") => ({
  completedAt: DateTime.makeUnsafe(FAILED_AT),
  title: "Claude stopped without saying why",
  failure: {
    class: "provider_error",
    message: "First text.",
    code: null,
    retryable: null,
    unexplained: { saw, agentHasMessage, agentInstanceId: ProviderInstanceId.make("claude-work") },
  } satisfies OrchestrationV2ProviderFailure,
});
const signedOut = { auth: { status: "unauthenticated" } } as const;

it("names a state only from a check made after the failure", () => {
  const first = { message: "First text.", button: "Check Claude" };
  expect(unexplainedFailureHelp(item(), [claude({})])).toEqual(first);
  expect(unexplainedFailureHelp(item(), [claude({ ...signedOut, checkedAt: FAILED_AT })])).toEqual(
    first,
  );
  expect(unexplainedFailureHelp(item(), [claude({ ...signedOut, enabled: false })])).toEqual(first);
  expect(unexplainedFailureHelp(item(), [claude(signedOut)])).toEqual({
    message: 'Claude is signed out now. Sign in, then send "continue".',
    button: "Sign in to Claude",
    signedOut: true,
  });
  expect(unexplainedFailureHelp(item(false), [claude(signedOut)])?.message).toBe(
    "Claude is signed out now. Sign in, then send your message again.",
  );
  expect(unexplainedFailureHelp(item(), [claude({ ...signedOut, installed: false })])).toEqual({
    message: 'Claude is not installed now. Install it, then send "continue".',
    button: "Check Claude",
  });
});

it("names the computer to set the agent up on, for a phone", () => {
  const onStudio = (agent: ServerProvider, hasMessage = true) =>
    unexplainedFailureHelp(item(hasMessage), [agent], "Studio")?.message;
  expect(onStudio(claude(signedOut))).toBe(
    'Claude is signed out now. Sign in on Studio, then send "continue".',
  );
  expect(onStudio(claude({ installed: false }))).toBe(
    'Claude is not installed now. Install it on Studio, then send "continue".',
  );
  expect(onStudio(claude({}), false)).toBe(
    "Send your message again. If it stops again, check Claude on Studio.",
  );
});

it("offers no help for another agent, a break inside Weavewing or a failure with a reason", () => {
  expect(unexplainedFailureHelp(item(), [])).toBeNull();
  expect(unexplainedFailureHelp(item(true, "internal"), [claude(signedOut)])).toBeNull();
  const { unexplained: _, ...failure } = item().failure;
  expect(unexplainedFailureHelp({ ...item(), failure }, [claude(signedOut)])).toBeNull();
});

it("gives a thread the title instead of the advice, and a reason unchanged", () => {
  const { unexplained: _, ...failure } = item().failure;
  expect(failureLine(item())).toBe("Claude stopped without saying why");
  expect(failureLine({ ...item(), failure })).toBe("First text.");
  const row = (value: object) =>
    ({ type: "error", ...value }) as Parameters<typeof threadFailure>[0];
  expect(threadFailure(row(item()))?.message).toBe("Claude stopped without saying why");
  expect(threadFailure(row({ ...item(), failure }))).toBe(failure);
});
