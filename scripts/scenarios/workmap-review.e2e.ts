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
    await expect(screen.getByText("first fixture turn complete", { exact: false })).toBeVisible({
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
    await dispatch([
      {type:'group.create',groupId:initiative,homeProjectId:projectId,kind:'initiative',name:'Make exports reliable'},
      {type:'membership.add',groupId:initiative,threadId},
      {type:'group.set-lead',groupId:initiative,threadId},
      {type:'group.create',groupId:goal,kind:'goal',parentId:initiative,name:'Protect hidden columns'},
      {type:'group.create',groupId:other,kind:'goal',parentId:initiative,name:'Verify the Mac installer'},
      {type:'group.record-check',groupId:goal,checkId,expectedVersion:0,check:{title:'Access review',kind:'review',status:'failed',summary:'One export path still exposes hidden columns.',findings:['CSV ignores the visibility filter.']}}
    ]);
    await dispatch([{type:'group.record-check',groupId:goal,checkId,expectedVersion:1,check:{title:'Access review',kind:'review',status:'passed',summary:'Both export paths now respect visibility.',revision:'b91c02'}}]);
    openThreadInWorkmap({threadId,environmentId});
  })()`);
    await screen.getByRole("button", /Protect hidden columns/).tap();
    await screen.getByRole("button", "Access review Passed").tap();
    await expect(screen.getByText("Both export paths now respect visibility.")).toBeVisible();
    await app.screenshot("review");
    await screen.getByRole("button", "History and token usage").tap();
    await expect(screen.getByText("CSV ignores the visibility filter.")).toBeVisible();
    await app.screenshot("history");
  },
);
