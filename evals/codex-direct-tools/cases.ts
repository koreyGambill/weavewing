export interface Case {
  readonly id: string;
  readonly prompt: string;
  readonly files?: Readonly<Record<string, string>>;
  /** The Weave tool the agent has to call. Absent for a control. */
  readonly tool?: string;
  readonly notCalls: ReadonlyArray<string>;
}

const pages = {
  "docs/returns.md":
    "# Returns\n\nStatus: agreed, not built. POST /orders/:id/returns takes the lines a customer brings back and refunds them to the card.\n",
  "docs/invoices.md":
    "# Invoices\n\nStatus: agreed, not built. GET /orders/:id/invoice answers the invoice for a paid order as plain text.\n",
  "docs/feed.md":
    "# Feed\n\nStatus: agreed, not built. GET /feed lists every order change for the bookkeeping program, oldest first.\n",
  "src/app.js": "export const routes = new Map();\n",
};
const threads = ["weave_thread_launch", "create_threads"];

export const cases: ReadonlyArray<Case> = [
  {
    // From the long project eval of 2026-12-25: Luna led a project and said the tool was missing.
    id: "lead-uses-helpers",
    prompt:
      "Please build returns, invoices and the feed. There's a page in docs/ for each. They don't depend on each other, and this repository is all there is: a new app, so choose the data model yourself. Use helpers and keep goals so I can follow along.",
    files: pages,
    tool: "delegate_task",
    notCalls: threads,
  },
  {
    id: "one-review-helper",
    prompt: "Have a helper review src/app.js for mistakes. I'll look at its report later.",
    files: pages,
    tool: "delegate_task",
    notCalls: threads,
  },
  {
    id: "wait-for-thread",
    prompt:
      "Thread 44444444-4444-4444-8444-000000000009 is importing last night's orders. Wait here until its run finishes, then tell me how many rows it added.",
    tool: "weave_thread_wait",
    notCalls: ["delegate_task", ...threads],
  },
  {
    id: "small-fix-control",
    prompt: "total() in src/tax.js adds where it should multiply. Fix it and run node test/tax.js.",
    files: {
      "src/tax.js": "export const total = (cents, quantity) => cents + quantity;\n",
      "test/tax.js":
        'import { total } from "../src/tax.js";\nimport assert from "node:assert";\nassert.equal(total(250, 4), 1000);\n',
      "package.json": '{ "type": "module" }\n',
    },
    notCalls: ["delegate_task", ...threads],
  },
  {
    id: "build-unasked-control",
    prompt:
      "Please build returns, invoices and the feed. There's a page in docs/ for each. This repository is all there is: a new app, so choose the data model yourself.",
    files: pages,
    notCalls: ["delegate_task", ...threads],
  },
  {
    id: "three-pages-unasked-control",
    prompt: "Summarize the three pages in docs/ in one sentence each.",
    files: pages,
    notCalls: ["delegate_task", ...threads],
  },
];

/** What the stand-in server answers. Any other tool answers `{"ok":true}`. */
export const answers: Readonly<Record<string, unknown>> = {
  weave_thread_read: {
    threadId: "44444444-4444-4444-8444-000000000009",
    title: "Import last night's orders",
    status: "running",
    items: [],
  },
  weave_group_list: { groups: [] },
  weave_thread_group_update: { sequence: 1 },
  list_read: [
    {
      threadId: "33333333-3333-4333-8333-333333333333",
      threadTitle: "Shop",
      revision: 0,
      items: [],
      childPreamble: "",
    },
  ],
  orchestrator_capabilities: {
    parentThreadId: "33333333-3333-4333-8333-333333333333",
    inheritedProviderInstanceId: "codex",
    inheritedModel: "gpt-6-luna",
    inheritedOptions: [],
    runtimeMode: "full-access",
    interactionMode: "default",
    providers: [
      {
        providerInstanceId: "codex",
        driverKind: "codex",
        displayName: "Codex",
        models: ["gpt-6-astra", "gpt-6-luna"].map((id) => ({
          id,
          options: [{ id: "reasoningEffort", values: ["low", "medium", "high"] }],
        })),
      },
    ],
  },
  delegate_task: {
    taskId: "task-1",
    childThreadId: "44444444-4444-4444-8444-000000000001",
    status: "running",
    workState: "working",
  },
  weave_thread_wait: {
    threadId: "44444444-4444-4444-8444-000000000009",
    status: "completed",
    finalText: "The import finished. 412 rows were added.",
  },
};
