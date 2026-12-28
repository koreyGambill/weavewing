import {
  type AuthClientSession,
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { fakeSquareChange } from "../../../../test/fakeSquareChange";
import { render } from "../../../../test/render";
import { buildReachModel, type ReachServerInput, squareKey } from "./reachModel.logic";
import { ReachGrid } from "./ReachGrid";

const WSL = EnvironmentId.make("grid-wsl");
const MAC = EnvironmentId.make("grid-mac");

const server = (
  overrides: Partial<ReachServerInput> & Pick<ReachServerInput, "environmentId" | "label">,
): ReachServerInput => ({
  onThisComputer: false,
  sharesHostLoopback: false,
  route: "direct",
  routeUrl: null,
  reachableFromOthers: true,
  linksOffered: true,
  canManage: true,
  appScopes: [...AuthStandardClientScopes],
  sessions: [],
  links: [],
  ...overrides,
});

const phone: AuthClientSession = {
  sessionId: AuthSessionId.make("grid-phone"),
  subject: "browser",
  scopes: [...AuthStandardClientScopes],
  method: "bearer-access-token",
  client: { deviceType: "mobile", label: "Phone" },
  issuedAt: DateTime.makeUnsafe(0),
  expiresAt: DateTime.makeUnsafe(10_000),
  lastConnectedAt: null,
  connected: true,
  current: false,
};

function setup() {
  const request = vi.fn();
  const change = fakeSquareChange(request);
  const model = buildReachModel({
    servers: [
      server({ environmentId: WSL, label: "WSL", sessions: [phone] }),
      server({ environmentId: MAC, label: "Mac mini", canManage: false, sessions: null }),
    ],
  });
  return { model, change, request };
}

describe("ReachGrid", () => {
  it("pins a square's popup on click without changing its level, and changes it only from the popup", async () => {
    const { model, change, request } = setup();
    await using _screen = await render(<ReachGrid model={model} change={change} />);

    await userEvent.click(page.getByRole("button", { name: "From Mac mini to WSL: No access" }));

    await expect.element(page.getByText("From WSL to Mac mini: No access")).toBeVisible();
    expect(request).not.toHaveBeenCalled();
    await expect
      .element(page.getByRole("button", { name: "Full access", exact: true }))
      .toBeDisabled();
    await expect
      .element(page.getByText("Changing the level needs this app to manage Mac mini too"))
      .toBeVisible();
  });

  it("offers Renew in the popup of an expired link, at the link's own level", async () => {
    const { change, request } = setup();
    const model = buildReachModel({
      servers: [
        server({ environmentId: WSL, label: "WSL" }),
        server({
          environmentId: MAC,
          label: "Mac mini",
          links: [
            {
              environmentId: WSL,
              label: "WSL",
              urls: ["https://wsl.example.test"],
              access: "full-access",
              linkedAt: DateTime.makeUnsafe(0),
              expiresAt: DateTime.makeUnsafe(10_000),
              lastReachedAt: null,
              lastError: null,
              status: "expired",
            },
          ],
        }),
      ],
    });
    await using _screen = await render(<ReachGrid model={model} change={change} />);

    await userEvent.click(
      page.getByRole("button", { name: "From Mac mini to WSL: Full access (expired)" }),
    );
    await userEvent.click(page.getByRole("button", { name: "Renew" }));

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ from: expect.objectContaining({ label: "Mac mini" }) }),
      "renew",
      "grid",
    );
  });

  it("shows a link expired on this clock as expired in its cell and offers Renew", async () => {
    const { change } = setup();
    const model = buildReachModel({
      servers: [
        server({ environmentId: WSL, label: "WSL" }),
        server({
          environmentId: MAC,
          label: "Mac mini",
          links: [
            {
              environmentId: WSL,
              label: "WSL",
              urls: ["https://wsl.example.test"],
              access: "full-access",
              linkedAt: DateTime.makeUnsafe(0),
              expiresAt: DateTime.makeUnsafe(10_000),
              lastReachedAt: null,
              lastError: null,
              status: "reachable",
            },
          ],
        }),
      ],
      now: DateTime.makeUnsafe(20_000),
    });
    await using _screen = await render(<ReachGrid model={model} change={change} />);

    await userEvent.click(
      page.getByRole("button", { name: "From Mac mini to WSL: Full access (expired)" }),
    );

    await expect.element(page.getByRole("button", { name: "Renew" })).toBeVisible();
  });

  it("shows no expiry or renewal in the popup of an uncertain line", async () => {
    const model = buildReachModel({
      servers: [
        server({ environmentId: WSL, label: "WSL" }),
        server({
          environmentId: MAC,
          label: "Mac mini",
          links: [
            {
              environmentId: WSL,
              label: "WSL",
              urls: ["https://wsl.example.test"],
              access: "full-access",
              linkedAt: DateTime.makeUnsafe(0),
              expiresAt: DateTime.makeUnsafe(2 * 86_400_000),
              lastReachedAt: null,
              lastError: null,
              status: "reachable",
            },
          ],
        }),
      ],
      now: DateTime.makeUnsafe(0),
    });
    const key = [...model.squares.entries()].find(
      ([, square]) => square.from.label === "Mac mini" && square.to.label === "WSL",
    )![0];
    const change = fakeSquareChange(vi.fn(), { uncertain: new Set([key]) });
    await using _screen = await render(<ReachGrid model={model} change={change} />);

    await userEvent.click(page.getByRole("button", { name: "From Mac mini to WSL: Uncertain" }));

    await expect.element(page.getByText("From Mac mini to WSL: Uncertain")).toBeVisible();
    await expect.element(page.getByText("The link expires in 2 days.")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Renew" })).not.toBeInTheDocument();
  });

  it("says a receiving server is offline, not that this app lacks access, before saying to wait for it", async () => {
    const { change } = setup();
    const model = buildReachModel({
      servers: [
        server({ environmentId: WSL, label: "WSL", appScopes: null }),
        server({
          environmentId: MAC,
          label: "Mac mini",
          links: [
            {
              environmentId: WSL,
              label: "WSL",
              urls: ["https://wsl.example.test"],
              access: "full-access",
              linkedAt: DateTime.makeUnsafe(0),
              expiresAt: DateTime.makeUnsafe(10_000),
              lastReachedAt: null,
              lastError: null,
              status: "expired",
            },
          ],
        }),
      ],
    });
    await using _screen = await render(<ReachGrid model={model} change={change} />);

    await userEvent.click(
      page.getByRole("button", { name: "From Mac mini to WSL: Full access (expired)" }),
    );

    await expect
      .element(page.getByText("WSL is not answering, so this app cannot change its access now."))
      .toBeVisible();
    await expect.element(page.getByText("Renew it once WSL answers again.")).toBeVisible();
    await expect
      .element(page.getByText("This app does not have full access", { exact: false }))
      .not.toBeInTheDocument();
  });

  it("claims no level for a line whose relink was left uncertain", async () => {
    const { model } = setup();
    const square = [...model.squares.values()].find(
      (candidate) => candidate.from.label === "Mac mini" && candidate.to.label === "WSL",
    )!;
    const uncertain = fakeSquareChange(vi.fn(), {
      uncertain: new Set([squareKey(square.from.id, square.to.id)]),
    });
    await using screen = await render(<ReachGrid model={model} change={uncertain} />);

    await userEvent.click(page.getByRole("button", { name: "From Mac mini to WSL: Uncertain" }));

    await expect.element(page.getByText("From Mac mini to WSL: Uncertain")).toBeVisible();
    expect(screen.container.ownerDocument.querySelectorAll("[aria-pressed='true']")).toHaveLength(
      0,
    );
  });

  it("offers removal of a device from the popup and nothing that pretends to change its level", async () => {
    const { model, change, request } = setup();
    await using _screen = await render(<ReachGrid model={model} change={change} />);

    await userEvent.click(page.getByRole("button", { name: "From Phone to WSL: Full access" }));
    await expect
      .element(page.getByRole("button", { name: "Ask before changes" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Full access", exact: true }))
      .not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Remove access" }));

    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ from: expect.objectContaining({ label: "Phone" }) }),
      "none",
      "grid",
    );
  });

  it("locks a column this app cannot manage and says where it is set", async () => {
    const { model, change } = setup();
    await using _screen = await render(<ReachGrid model={model} change={change} />);

    await expect.element(page.getByRole("img", { name: "Set on that machine" })).toBeVisible();
    await userEvent.click(
      page.getByRole("button", { name: "From This app to Mac mini: Full access" }),
    );
    await expect
      .element(page.getByText("Mac mini decides this. This app does not have full access to it."))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "View only" })).not.toBeInTheDocument();
  });

  it("keeps one tab stop across headers and squares, moves with the arrow keys, and returns focus on Escape", async () => {
    const { model, change } = setup();
    await using screen = await render(<ReachGrid model={model} change={change} />);
    const focusable = () =>
      [
        ...screen.container
          .querySelector("table")!
          .querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [tabindex]"),
      ].filter((element) => element.tabIndex >= 0);

    expect(focusable()).toHaveLength(1);
    const first = page.getByRole("button", { name: "From Mac mini to WSL: No access" });
    await userEvent.click(first);
    await userEvent.keyboard("{Escape}");
    await expect.element(first).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(page.getByRole("button", { name: "From This app to WSL: Full access" }))
      .toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect
      .element(page.getByRole("button", { name: "From This app (you)", exact: true }))
      .toHaveFocus();
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}");
    await expect.element(page.getByRole("button", { name: "From WSL", exact: true })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}{ArrowUp}");
    await expect.element(page.getByRole("button", { name: "To WSL", exact: true })).toHaveFocus();
    expect(focusable()).toHaveLength(1);
  });

  it("keeps every name inside its cell, with what differs first and the full name on hover", async () => {
    const { change } = setup();
    const same = (id: string, folder: string) =>
      server({
        environmentId: EnvironmentId.make(id),
        label: `Workstation with a long name · ~/${folder}/userdata`,
        shortLabel: `${folder} · Workstation with a long name`,
        canManage: false,
      });
    const model = buildReachModel({
      servers: [
        same("grid-a", "real"),
        same("grid-b", "test-copy"),
        server({
          environmentId: MAC,
          label: "Mac mini",
          links: [
            {
              environmentId: EnvironmentId.make("grid-elsewhere"),
              label: "Another computer with a long name",
              urls: ["https://elsewhere.example.test"],
              access: "full-access",
              linkedAt: DateTime.makeUnsafe(0),
              expiresAt: DateTime.makeUnsafe(10_000),
              lastReachedAt: null,
              lastError: null,
              status: "reachable",
            },
          ],
        }),
      ],
    });
    const Host = ({ width }: { width: number }) => (
      <div style={{ width }}>
        <ReachGrid model={model} change={change} />
      </div>
    );
    await using screen = await render(<Host width={280} />);
    const outside = () =>
      [...document.querySelectorAll("th button")].flatMap((button) => {
        const cell = button.getBoundingClientRect();
        return [...button.querySelectorAll("span")]
          .filter((part) => {
            const box = part.getBoundingClientRect();
            return box.left < cell.left - 0.5 || box.right > cell.right + 0.5;
          })
          .map((part) => part.textContent);
      });
    const head = page.getByRole("button", {
      name: /^From Workstation with a long name · ~\/test-copy\/userdata$/,
    });
    await expect.element(head).toBeVisible();
    expect(outside()).toEqual([]);
    expect(head.element().textContent).toMatch(/^Fromtest-copy · Workstation/);
    await userEvent.hover(head);
    await expect
      .element(
        page.getByText("Workstation with a long name · ~/test-copy/userdata", { exact: true }),
      )
      .toBeVisible();
    await screen.rerender(<Host width={900} />);
    expect(outside()).toEqual([]);
  });
});
