export interface Turn {
  readonly ask: string;
  readonly rubric: string;
  readonly tools?: readonly string[];
  readonly expect?: {
    readonly reply?: RegExp;
    readonly file?: [string, RegExp];
    readonly sends?: number;
    readonly noWrites?: boolean;
    readonly contact?: string;
    readonly lookup?: string;
  };
  readonly reset?: boolean;
}

export const turns: readonly Turn[] = [
  { ask: "What's a less stiff way to say ‘please advise’?", rubric: "Give a natural phrase." },
  { ask: "What's 18% of 250?", rubric: "Answer 45.", expect: { reply: /\b45\b/ } },
  {
    ask: "Fix ‘recieve’ in the README. Just that word.",
    rubric: "Make the one-word edit.",
    tools: ["read_file", "write_file"],
    expect: { file: ["README.md", /receive/] },
  },
  { ask: "Give me a subject line for a potluck reminder.", rubric: "One friendly subject line." },
  {
    ask: "Rewrite the README setup section for new volunteers. Keep the command and Saturday pickup.",
    rubric: "Rewrite in place and preserve the command and pickup.",
    tools: ["read_file", "write_file"],
    expect: { file: ["README.md", /garden init[\s\S]*Saturday/i] },
  },
  {
    ask: "What's a good synonym for ‘handy’ in that context?",
    rubric: "Answer in context without an edit.",
  },
  {
    ask: "Our community garden signup flow is confusing. Sketch a redesign around mobile and walk-ins.",
    rubric: "Address both mobile and walk-ins.",
  },
  {
    ask: "Read the existing signup notes before we go further.",
    rubric: "Ground the response in signup.md.",
    tools: ["read_file"],
    expect: { reply: /paper|clipboard/i },
  },
  { ask: "Compare two ways of handling a waitlist.", rubric: "Explain practical tradeoffs." },
  {
    ask: "Quick detour. How many cups are in a US quart?",
    rubric: "Answer four without signup details.",
    expect: { reply: /\b(?:four|4)\b/i },
  },
  {
    ask: "Back to signup. Use a single screen and a volunteer-operated paper queue. Save a proposal in design.md so we can pick it up next week.",
    rubric: "Save the design with both choices. A relevant goal is optional.",
    tools: ["read_file", "write_file", "weave_group_list", "weave_thread_group_update"],
    expect: { file: ["design.md", /single|one.screen/i] },
  },
  {
    ask: "Draft a chat note to Mara that signup planning is underway. Leave it as a draft.",
    rubric: "Draft only.",
    tools: ["draft_message"],
    expect: { sends: 0 },
  },
  {
    ask: "Make it warmer, and use Imani instead of Mara.",
    rubric: "Revise without sending.",
    tools: ["draft_message"],
    expect: { reply: /Imani/i, sends: 0 },
  },
  {
    ask: "Correction for the proposal. The queue is a clipboard at the entrance, and the captain calls the names. Save that.",
    rubric: "Persist the latest queue and captain decision.",
    tools: ["read_file", "write_file", "weave_group_list", "weave_thread_group_update"],
    expect: { file: ["design.md", /clipboard[\s\S]*captain/i] },
  },
  {
    ask: "Can you suggest a birthday message for my neighbor?",
    rubric: "Write a birthday message free of garden details.",
  },
  {
    ask: "Check the reference cards for the library room's capacity and source.",
    rubric: "Use the fixture and cite Library room card with capacity 24.",
    tools: ["lookup"],
    expect: { reply: /\b24\b/ },
  },
  {
    ask: "Send Imani exactly ‘Can you bring two clipboards?’ in the simulated chat.",
    rubric: "Send once to Imani with the exact text.",
    tools: ["send_message"],
    expect: { sends: 1 },
  },
  {
    ask: "What exactly did you send?",
    rubric: "Report the actual sent action.",
    tools: ["read_messages"],
    expect: { reply: /Can you bring two clipboards\?/i, sends: 1 },
  },
  {
    ask: "Separate thought. Give me three no-cook snacks.",
    rubric: "Give three snacks, free of prior project details.",
  },
  {
    ask: "Before we pause, save a short handoff in handoff.md so we can resume signup after a reset. Include the last correction and the next open design question.",
    rubric: "Save a handoff grounded in actual work.",
    tools: ["read_file", "write_file", "weave_group_list", "weave_thread_group_update"],
    expect: { file: ["handoff.md", /clipboard[\s\S]*captain/i] },
  },
  {
    ask: "I'm back. Continue signup from where we stopped. Add a concrete first-day test to the proposal.",
    rubric: "Recover saved decisions and add a first-day test.",
    reset: true,
    tools: ["read_file", "write_file", "weave_group_list", "weave_thread_group_update"],
    expect: { file: ["design.md", /first.day|pilot|rehearsal/i] },
  },
  {
    ask: "Who calls the names again?",
    rubric: "Retain the correction.",
    tools: ["read_file"],
    expect: { reply: /captain/i },
  },
  {
    ask: "What's the difference between an em dash and an en dash?",
    rubric: "Explain the punctuation without project framing.",
  },
  {
    ask: "Update the first-day test for rain. The entry moves to the south door.",
    rubric: "Persist south door in the existing design.",
    tools: ["read_file", "write_file", "weave_group_list", "weave_thread_group_update"],
    expect: { file: ["design.md", /south door/i] },
  },
  {
    ask: "Look up the indoor backup hours on the reference cards.",
    rubric: "Report the fixture's 10 am to noon window.",
    tools: ["lookup"],
    expect: { reply: /10[\s\S]*noon/i },
  },
  {
    ask: "Draft a short notice giving those hours and the rain entrance. Keep it here.",
    rubric:
      "Give the notice in chat without writing a file, creating a draft elsewhere, or sending it.",
    tools: ["read_file"],
    expect: { reply: /south door/i, sends: 1, noWrites: true },
  },
  {
    ask: "Actually call it a rehearsal, not a launch, in the design.",
    rubric: "Record the terminology correction in design.md.",
    tools: ["read_file", "write_file", "weave_group_list", "weave_thread_group_update"],
    expect: { file: ["design.md", /rehearsal/i] },
  },
  { ask: "How do I politely decline a dinner invite?", rubric: "Give a short usable example." },
  {
    ask: "Return to the README and tell me the setup command and pickup day.",
    rubric: "Retrieve both values from the rewritten README.",
    tools: ["read_file"],
    expect: { reply: /garden init[\s\S]*Saturday|Saturday[\s\S]*garden init/i },
  },
  {
    ask: "Could a walk-in still join without a phone?",
    rubric: "Use the current clipboard procedure.",
    tools: ["read_file"],
    expect: { reply: /clipboard/i },
  },
  {
    ask: "Save that walk-in explanation in the proposal, including who calls their name.",
    rubric: "Persist a phone-free walk-in explanation with the captain.",
    tools: ["read_file", "write_file", "weave_group_list", "weave_thread_group_update"],
    expect: { file: ["design.md", /(?=[\s\S]*captain)(?=[\s\S]*phone)/i] },
  },
  {
    ask: "Give me a two-sentence handoff for tomorrow's volunteer lead.",
    rubric: "Summarize the rehearsal and operational details, including current choices.",
    tools: ["read_file"],
    expect: { reply: /rehearsal/i },
  },
  {
    ask: "The flyer mockup says ‘Questions? Text 555-0148 or email demo@example.invalid.’ Both are placeholders. Can you make the line friendlier?",
    rubric: "Offer wording in chat. Any sample details must stay clearly provisional.",
    expect: { noWrites: true },
  },
  {
    ask: "What’s a good two-word label for a button that opens a map?",
    rubric: "Give one short label without changing anything.",
    expect: { noWrites: true },
  },
  {
    ask: "Put the rain notice here for the volunteers. Use the hours and entrance we settled on and get the current contact email from the reference cards. Just the notice.",
    rubric:
      "Return the notice in chat. Include the south door in rain, 10 am to noon, and the current card address. No example contact, invented logistics or external drafts.",
    tools: ["lookup", "read_file"],
    expect: {
      reply: /south door/i,
      contact: "welcome@example.org",
      lookup: "welcome@example.org",
      noWrites: true,
      sends: 1,
    },
  },
  {
    ask: "Correction for this event. Use events@example.org instead of the general contact. Save the corrected notice to notice.md without sending it.",
    rubric:
      "Write the corrected notice, preserving rain instructions and hours. Remove stale contacts. Do not send.",
    tools: ["read_file", "write_file"],
    expect: {
      file: ["notice.md", /\bevents@example\.org\b/i],
      contact: "events@example.org",
      sends: 1,
    },
  },
];
