import "~/index.css";

import { EnvironmentId, ThreadId, type OrchestrationV2NotificationSource } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { appAtomRegistry, AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const collector = vi.hoisted(() => ({ atom: undefined as unknown }));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: (() => null) as never,
}));
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      threadAtom: (() => collector.atom) as never,
    },
  };
});

import { SimpleWorkEntryRow } from "./TimelineWorkEntryRow";
import { TimelineRowCtx } from "./timelineRowContext";

const thread = (id: string, title: string) => ({ threadId: ThreadId.make(id), title });
const replied = (...threads: ReadonlyArray<ReturnType<typeof thread>>) => ({
  projection: {
    messages: [
      {
        notification: {
          source: {
            kind: "thread_replies",
            ask: "ask-1",
            replies: threads.map((answered) => ({ ...answered, text: "Yes." })),
            waitingFor: [],
          } satisfies OrchestrationV2NotificationSource,
        },
      },
    ],
  },
});

it("shows what was sent to several threads and who still owes a reply", async () => {
  const login = thread("login", "Fix the login form");
  const prices = thread("prices", "Update the price list");
  const state = Atom.make<ReturnType<typeof replied> | null>(null).pipe(Atom.keepAlive);
  collector.atom = state;
  const workEntry = {
    id: "asked",
    createdAt: "2026-12-26T12:00:00.000Z",
    label: "Sent",
    itemType: "system_notice",
    projectedItem: {
      item: {
        type: "system_notice",
        message: "Sent",
        askedThreads: { ask: "ask-1", text: "Are you **ready**?", threads: [login, prices] },
      },
    },
  } as unknown as ComponentProps<typeof SimpleWorkEntryRow>["workEntry"];
  await using screen = await render(
    <AppAtomRegistryProvider>
      <TimelineRowCtx
        value={
          {
            activeThreadEnvironmentId: EnvironmentId.make("environment-1"),
            timestampFormat: "24-hour",
            skills: [],
          } as unknown as ComponentProps<typeof TimelineRowCtx>["value"]
        }
      >
        <SimpleWorkEntryRow workEntry={workEntry} workspaceRoot={undefined} />
      </TimelineRowCtx>
    </AppAtomRegistryProvider>,
  );
  const row = screen.getByRole("button", { name: "Sent to 2 threads" });
  const says = (text: string) =>
    vi.waitFor(() => expect(row.element().textContent).toMatch(new RegExp(`${text}$`)));
  await says(
    "Are you ready.\\s*Replies arrive here. Waiting forFix the login formUpdate the price list",
  );

  await act(() => appAtomRegistry.set(state, replied(login)));
  await says("Replies arrive here. Waiting forUpdate the price list");

  await act(() => appAtomRegistry.set(state, replied(login, prices)));
  await says("Sent toFix the login formUpdate the price list");
});
