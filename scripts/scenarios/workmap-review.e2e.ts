import { expect } from "e2e";
import { test, WEB } from "./weave.ts";

test(
  "Workmap keeps a review on an open goal and shows its earlier findings",
  WEB,
  async ({ weave, app, screen, browser }) => {
    const project = await weave.project("Report exports");
    const thread = await weave.thread({
      project,
      title: "Coordinate exports",
      messages: ["Check the export rules."],
    });
    await weave.open(thread);
    await expect(screen.getByRole("heading", "Coordinate exports")).toBeVisible({
      timeout: 60000,
    });
    // Seed through the same authenticated command the initiative editor uses.
    await browser.evaluate(`(async () => {
    const {appAtomRegistry} = await import('/src/rpc/atomRegistry.ts');
    const {groupEnvironment} = await import('/src/state/groups.ts');
    const {environmentThreadShells} = await import('/src/state/threads.ts');
    const {openThreadInWorkmap} = await import('/src/views/workmap/openInWorkmap.ts');
    const threadId = ${JSON.stringify(thread.threadId)};
    const {environmentId,projectId} = appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom).find(t=>t.id===threadId);
    const initiative = crypto.randomUUID(), goal = crypto.randomUUID(), other = crypto.randomUUID(), checkId=crypto.randomUUID();
    const dispatch = async commands => {
      const result = await groupEnvironment.dispatch.run(appAtomRegistry, {environmentId,input:{commandId:crypto.randomUUID(),commands}});
      if (result._tag === 'Failure') throw new Error(String(result.cause));
    };
    const securityId = crypto.randomUUID();
    window.withdrawSecurityCheck = () => dispatch([{type:'group.withdraw-check',groupId:goal,checkId:securityId,expectedVersion:5}]);
    await dispatch([
      {type:'group.create',groupId:initiative,homeProjectId:projectId,kind:'initiative',name:'Make exports reliable'},
      {type:'membership.add',groupId:initiative,threadId},
      {type:'group.set-lead',groupId:initiative,threadId},
      {type:'group.create',groupId:goal,kind:'goal',parentId:initiative,name:'Protect hidden columns'},
      {type:'group.create',groupId:other,kind:'goal',parentId:initiative,name:'Verify the Mac installer'},
      {type:'group.record-check',groupId:goal,checkId:securityId,expectedVersion:0,check:{title:'Verify export rules',kind:'security',status:'pending',revision:'b91c02a'}},
      ...['implementation','test'].map((kind,i)=>({type:'group.record-check',groupId:goal,checkId:crypto.randomUUID(),expectedVersion:0,check:{title:i?'Test':'Implement',kind,status:'passed'}})),
      {type:'group.record-check',groupId:goal,checkId,expectedVersion:0,check:{title:'Access review',kind:'review',status:'failed',summary:'One export path still exposes hidden columns.',findings:['CSV ignores the visibility filter.']}},
      ...['docs','landing','verification'].map((kind,i)=>({type:'group.record-check',groupId:goal,checkId:crypto.randomUUID(),expectedVersion:0,check:{title:['Document','Land','Verify'][i],kind,status:'pending'}}))
    ]);
    await dispatch([{type:'group.record-check',groupId:goal,checkId,expectedVersion:1,check:{title:'Access review',kind:'review',status:'passed',summary:'Both export paths now respect visibility.',revision:'b91c02'}}]);
    openThreadInWorkmap({threadId,environmentId});
  })()`);
    const activate = async (name: string | RegExp) => {
      const button = screen.getByRole("button", name);
      await expect(button).toBeEnabled();
      await button.focus();
      await browser.keyboard.press("Enter");
    };
    await activate(/Protect hidden columns/);
    await activate("Access review Passed");
    await expect(screen.getByText("Both export paths now respect visibility.")).toBeVisible();
    await app.screenshot("review");
    await activate("Maximize side panel");
    await activate(/Verify the Mac installer/);
    await activate("Customize starters");
    await screen.getByRole("textbox", "Step 1 name").fill("Build the signed app");
    await app.screenshot("starters");
    await activate("Save starters");
    await expect(screen.getByRole("button", "Start with code checks")).toBeVisible();
    await activate("Start with security checks");
    await expect(screen.getByRole("button", "Security review Pending")).toBeVisible();
    await app.screenshot("expanded");
    await activate("History and token usage");
    await expect(screen.getByText("CSV ignores the visibility filter.")).toBeVisible();
    await app.screenshot("history");
    await activate("Verify export rules Pending");
    await activate("Record inconclusive attempt");
    await screen.getByRole("textbox", "Attempt reason").fill("The export fixture is missing.");
    await activate("Save attempt");
    await expect(screen.getByText("Last attempt · Inconclusive")).toBeVisible();
    await activate("Attach test report");
    const choose = async (label: string, option: string) => {
      await screen.getByRole("combobox", label).tap();
      await screen.getByRole("option", option, { exact: true }).tap();
    };
    await choose("Selection", "Selected");
    await choose("Reported result", "Passed");
    await choose("Relevance", "Unrelated");
    await screen.getByRole("textbox", /Tested commit/).fill("acd5123");
    await screen.getByRole("textbox", /Executed test names/).fill("Formats the export date");
    await screen
      .getByRole("textbox", /Why the tests relate/)
      .fill("The date test never checks hidden columns.");
    await activate("Save test report");
    await expect(screen.getByText(/Stale for check revision/)).toBeVisible();
    await expect(screen.getByText("Last attempt · Inconclusive")).toBeVisible();
    await expect(screen.getByRole("button", "Verify export rules Pending")).toBeVisible();
    await app.screenshot("pending-evidence");
    await activate("History and token usage");
    await expect(screen.getByText(/Attempt reason · The export fixture is missing/)).toBeVisible();
    await expect(screen.getByText(/Test report attached by a user/)).toBeVisible();
    await browser.evaluate(
      'document.querySelector("[aria-label^=Check][aria-label$=history]")?.scrollIntoView({block:"center"})',
    );
    await app.screenshot("attempt-history");
    await activate("Withdraw check");
    await screen.getByText("Withdrawn checks (1)").focus();
    await browser.keyboard.press("Enter");
    await activate("Restore Verify export rules");
    await expect(screen.getByText("Last attempt · Inconclusive")).toBeVisible();
    await expect(screen.getByText(/Report attached by a user/)).toBeVisible();
    await expect(screen.getByText(/Attempt recorded by a user/)).toBeVisible();
    await expect(screen.getByRole("button", "Verify export rules Pending")).toBeVisible();
    await app.screenshot("restored-evidence");
    await activate("Record inconclusive attempt");
    const reason = screen.getByRole("textbox", "Attempt reason");
    await reason.fill("Keep my unsaved findings");
    await browser.evaluate("window.withdrawSecurityCheck()");
    await expect(screen.getByRole("alert")).toBeVisible();
    await expect
      .poll(() => browser.evaluate('document.querySelector("textarea[name=reason]")?.value'))
      .toBe("Keep my unsaved findings");
    await expect(screen.getByRole("button", "Save attempt")).not.toBeEnabled();
    await app.screenshot("withdrawn-draft");
    await activate("Cancel");
    await expect(screen.getByRole("button", "Add check").first()).toBeEnabled();
  },
);
