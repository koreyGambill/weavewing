import { MonitoringError, type ThreadId } from "@weave/contracts";
import { McpProviderSessions } from "@weave/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { DeviceService } from "../device/DeviceService.ts";
import { PreviewAutomationBroker } from "../mcp/PreviewAutomationBroker.ts";
import { MonitoringDialogue } from "../monitoring/MonitoringDialogue.ts";
import { TerminalManager } from "../terminal/Manager.ts";

/**
 * Terminals, previews, devices and monitoring need a process or a browser, and keep what they hold
 * by thread. These stand-ins note for which thread a tool asked, and answer as if that thread had
 * something private.
 */
export const threadStandIns = (secretOf: (threadId: string) => string) => {
  const askedFor = new Set<string>();
  const heldBy = (threadId: string) =>
    Effect.sync(() => {
      askedFor.add(threadId);
      return secretOf(threadId);
    });
  const hostId = "local" as never;
  const phone = (name: string) =>
    ({
      hostId,
      id: "phone",
      platform: "android",
      name,
      version: "1",
      booted: true,
      physical: false,
    }) as never;
  const session = (threadId: ThreadId) =>
    heldBy(threadId).pipe(
      Effect.map(
        (secret) =>
          ({
            threadId,
            hostId,
            deviceId: `phone-${secret}`,
            platform: "android",
            openedAt: "2026-12-29T09:00:00.000Z",
          }) as never,
      ),
    );
  const devices = {
    hostStatus: "ready",
    hostStatuses: {},
    hosts: [],
    devices: [phone("Phone")],
    sessions: [],
    onboardingCompleted: true,
    agentAccessEnabled: true,
    hubBasePath: "/",
    revision: 1,
  } as never;
  const layer = Layer.mergeAll(
    Layer.mock(TerminalManager)({
      list: (threadId) =>
        heldBy(threadId).pipe(
          Effect.map((cwd) => [
            {
              terminalId: "terminal",
              cwd,
              status: "running" as const,
              hasRunningSubprocess: false,
              childCommand: null,
            },
          ]),
        ),
      read: ({ threadId }) =>
        heldBy(threadId).pipe(Effect.map((text) => ({ text, truncated: false }))),
      writeRunning: ({ threadId }) => Effect.asVoid(heldBy(threadId)),
    }),
    Layer.mock(PreviewAutomationBroker)({
      // One answer with the fields of every operation.
      invoke: ({ scope }) =>
        heldBy(scope.thread.threadId).pipe(
          Effect.map(
            (title) =>
              ({
                available: true,
                visible: true,
                tabId: "tab",
                url: "http://localhost:3000/",
                title,
                loading: false,
                setting: { _tag: "fill" },
                colorScheme: "dark",
                recording: true,
                startedAt: null,
                visibleText: title,
                interactiveElements: [],
                accessibilityTree: null,
                consoleEntries: [],
                networkEntries: [],
                actionTimeline: [],
                screenshot: { mimeType: "image/png", data: "", width: 1, height: 1 },
              }) as never,
          ),
        ),
    }),
    Layer.mock(DeviceService)({
      list: Effect.succeed(devices),
      state: Effect.succeed(devices),
      agentReadinessIfSupported: () => Effect.succeed({} as never),
      open: ({ threadId }) => session(threadId),
      agentTarget: ({ threadId }) =>
        heldBy(threadId).pipe(
          Effect.map((held) => ({ agentDeviceId: null, session: held, args: [] })),
        ),
      agentLauncher: ({ threadId }) =>
        heldBy(threadId).pipe(Effect.as(Option.some("agent-device"))),
      sessionsForThread: (threadId) => session(threadId).pipe(Effect.map((open) => [open])),
      screenshot: ({ deviceId }) =>
        Effect.succeed({ device: phone(deviceId), png: new Uint8Array() } as never),
      close: ({ threadId }) => Effect.asVoid(heldBy(threadId)),
    }),
    Layer.mock(McpProviderSessions)({
      recordHtmlRender: (threadId) => Effect.asVoid(heldBy(threadId)),
      takeHtmlRender: (threadId) => heldBy(threadId).pipe(Effect.as(undefined)),
    }),
    Layer.mock(MonitoringDialogue)({
      respond: ({ callerThreadId }) =>
        heldBy(callerThreadId ?? "nobody").pipe(
          Effect.andThen(Effect.fail(new MonitoringError({ operation: "response-scope" }))),
        ),
    }),
  );
  return { askedFor, layer };
};
