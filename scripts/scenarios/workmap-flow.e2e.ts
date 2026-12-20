import { expect } from "e2e";
import { test, WEB } from "./weave.ts";

test(
  "Workmap shows directed fan-out and cyclic waits in a synthetic thread projection",
  WEB,
  async ({ weave, app, screen, browser }) => {
    const project = await weave.project("Export flow fixture");
    const coordinator = await weave.thread({ project, title: "Coordinate exports", messages: [] });
    const implementer = await weave.thread({
      project,
      title: "Implement export filters",
      messages: [],
    });
    const reviewer = await weave.thread({
      project,
      title: "Review exported columns",
      messages: [],
    });
    await weave.open(coordinator);
    await expect(screen.getByRole("heading", "Coordinate exports")).toBeVisible({
      timeout: 60_000,
    });

    // Replay does not drive delegation tools. Supply synthetic relationships to the real client.
    await browser.evaluate(`(async () => {
      const { appAtomRegistry } = await import("/src/rpc/atomRegistry.ts");
      const { environmentThreadShells } = await import("/src/state/threads.ts");
      const { useToolSidebarStore } = await import("/src/toolSidebarStore.ts");
      const [coordinatorId, implementerId, reviewerId] = ${JSON.stringify([
        coordinator.threadId,
        implementer.threadId,
        reviewer.threadId,
      ])};
      const atom = environmentThreadShells.visibleThreadShellsAtom;
      const shells = appAtomRegistry.get(atom);
      const coordinator = shells.find(({ id }) => id === coordinatorId);
      const delegatedFrom = {
        environmentId: coordinator.environmentId,
        threadId: coordinatorId,
        title: coordinator.title,
      };
      const waiting = (shell, threadId, delegated) => ({
        ...shell,
        runtime: { ...shell.runtime, status: "running", updatedAt: "2000-01-01T00:00:00Z" },
        blockedOnThreadWait: true,
        awaitedThreads: [{ threadId, delegated }],
      });
      const projected = shells.map((shell) => {
        if (shell.id === coordinatorId) return waiting(shell, implementerId, true);
        if (shell.id === implementerId) {
          return waiting({ ...shell, delegatedFrom }, coordinatorId, false);
        }
        if (shell.id === reviewerId) return { ...shell, delegatedFrom };
        return shell;
      });
      appAtomRegistry.getNodes().get(atom).setValue(projected);
      const { dispatch } = useToolSidebarStore.getState();
      dispatch({ type: "show", view: "work-map", section: "work-map:workmap" });
      dispatch({ type: "resize", width: 300 });
    })()`);

    await expect(screen.getByRole("group", "Thread flow")).toBeVisible();
    const flowCards = '[aria-label="Flow threads"] li[tabindex="-1"]';
    await expect(browser.locator(flowCards)).toHaveCount(3);
    await expect(screen.getByText("2 stalled", { exact: true })).toBeVisible();
    const panelWidth = () =>
      browser.evaluate(
        'document.querySelector(".workspace-tools-panel")?.getBoundingClientRect().width ?? 0',
      );
    await expect.poll(panelWidth).toBe(300);
    await app.screenshot("synthetic-flow-300px");

    const maximize = screen.getByRole("button", "Maximize side panel");
    await maximize.focus();
    await browser.keyboard.press("Enter");
    await expect(screen.getByRole("button", "Restore side panel size")).toBeVisible();
    await expect.poll(panelWidth).toBeGreaterThan(300);
    await app.screenshot("synthetic-flow-expanded");

    await browser.locator(`${flowCards} > a:text-is("Coordinate exports")`).focus();
    await browser.keyboard.press("Tab");
    await expect
      .poll(() => browser.evaluate("document.activeElement?.textContent"))
      .toMatch(/^(Delegates to|Waits on) Implement export filters/);

    const activateEdge = async (source: string, edge: string, target: string) => {
      const sourceCard = `${flowCards}:has(> a:text-is(${JSON.stringify(source)}))`;
      const edgeButton = browser.locator(`${sourceCard} button:text-is(${JSON.stringify(edge)})`);
      await edgeButton.focus();
      await expect(edgeButton).toBeFocused();
      await browser.keyboard.press("Enter");
      await expect
        .poll(() => browser.evaluate("document.activeElement?.querySelector('a')?.textContent"))
        .toBe(target);
    };
    await activateEdge(
      "Coordinate exports",
      "Delegates to Review exported columns",
      "Review exported columns",
    );
    await activateEdge(
      "Coordinate exports",
      "Delegates to Implement export filters",
      "Implement export filters",
    );
    await activateEdge(
      "Coordinate exports",
      "Waits on Implement export filters (stalled)",
      "Implement export filters",
    );
    await activateEdge(
      "Implement export filters",
      "Waits on Coordinate exports (stalled)",
      "Coordinate exports",
    );
    await expect(browser.locator(flowCards)).toHaveCount(3);
  },
);
