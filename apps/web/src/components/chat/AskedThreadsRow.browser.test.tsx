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

const row = (replied: ReadonlyArray<string>) => (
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
                    ...(replied.includes(id) ? { replied: true } : {}),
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
  await using screen = await render(row([]));
  const says = (text: string) =>
    vi.waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Sent to 3 threads" }).element().textContent,
      ).toMatch(new RegExp(`${text}$`)),
    );
  await says(
    "Are you ready.\\s*Replies arrive here. Waiting for" +
      "Fix the login formUpdate the price listPending ApprovalOld notesArchived or deleted",
  );

  await screen.rerender(row(["login", "gone"]));
  await says("Replies arrive here. Waiting forUpdate the price listPending Approval");

  await screen.rerender(row(["login", "prices", "gone"]));
  await says("Sent toFix the login formUpdate the price listOld notes");
});
