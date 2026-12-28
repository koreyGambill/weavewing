import "~/index.css";

import { EnvironmentId, ThreadId } from "@weave/contracts";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { makeThreadFixture } from "../../test-fixtures";

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: ((ref: { readonly threadId: string }) =>
    ref.threadId === "gone"
      ? null
      : {
          ...makeThreadFixture({ id: ThreadId.make(ref.threadId) }),
          title: ref.threadId === "login" ? "Fix the login form" : "Update the price list",
          hasPendingApprovals: ref.threadId === "prices",
        }) as never,
}));

import { SimpleWorkEntryRow } from "./TimelineWorkEntryRow";
import { TimelineRowCtx } from "./timelineRowContext";

const row = (states: Record<string, string>) => (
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
      <SimpleWorkEntryRow
        workspaceRoot={undefined}
        workEntry={
          {
            id: "asked",
            createdAt: "2026-12-26T12:00:00.000Z",
            label: "Sent",
            itemType: "system_notice",
            projectedItem: {
              item: {
                type: "system_notice",
                message: "Sent",
                askedThreads: {
                  ask: "ask-1",
                  text: "Are you **ready**?",
                  threads: ["login", "prices", "gone"].map((id) => ({
                    threadId: ThreadId.make(id),
                    title: "Old notes",
                    ...(states[id] === undefined ? {} : { state: states[id] }),
                  })),
                },
              },
            },
          } as unknown as ComponentProps<typeof SimpleWorkEntryRow>["workEntry"]
        }
      />
    </TimelineRowCtx>
  </AppAtomRegistryProvider>
);

it("shows what was sent, who still owes a reply and what keeps them from it", async () => {
  await using screen = await render(row({ login: "sending", prices: "sending", gone: "sending" }));
  const says = (summary: string, text: string) =>
    vi.waitFor(() =>
      expect(screen.getByRole("button", { name: summary }).element().textContent).toMatch(
        new RegExp(`Are you ready.\\s*${text}$`),
      ),
    );
  const everyone =
    "Fix the login formUpdate the price listPending ApprovalOld notesArchived or deleted";
  await says("Sending to 3 threads", `Replies arrive here. Waiting for${everyone}`);

  await screen.rerender(row({}));
  await says("Sent to 3 threads", `Replies arrive here. Waiting for${everyone}`);

  await screen.rerender(row({ login: "answered", gone: "unsent" }));
  await says(
    "Sent to 2 threads",
    "Replies arrive here. Waiting forUpdate the price listPending Approval" +
      "Answered, passed on together with the others:Fix the login formNot sent toOld notes",
  );

  await screen.rerender(row({ login: "replied", prices: "replied", gone: "replied" }));
  await says("Sent to 3 threads", "Sent toFix the login formUpdate the price listOld notes");

  await screen.rerender(row({ login: "unsent", prices: "unsent", gone: "unsent" }));
  await says(
    "Not sent to 3 threads",
    "Not sent toFix the login formUpdate the price listOld notes",
  );
});
