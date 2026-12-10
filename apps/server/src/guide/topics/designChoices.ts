export const designChoices = `# Design choices

\`design_ask\` asks the user to choose between two or more options that are easier to judge with a picture: layouts, flows, visual styles, or approaches and plans drawn as small sketches. Use \`question_ask\` when a picture adds nothing, and a page from the \`pages\` topic when the user should tune, rank or mark something up rather than pick.

## What the user sees

One call is one card in the thread: your \`title\` and \`summary\`, then one choice at a time, with a stepper across the choices when there are several. A choice shows its \`prompt\` and \`details\`, and one tab per option labelled with the option's \`title\`. The open tab shows the option's \`what\`, \`cost\`, \`why\` and \`marks\`, its mock, and a Pick button. The card opens each choice on the recommended option. The user picks per choice and can add a note, then presses Answer all, or one choice's Answer, which puts the picks and notes in the composer; nothing reaches you until they send that message. The answers arrive like \`question_ask\` answers, one per choice.

## Before you ask

- **Read the real state.** Take the current design, values and constraints from the code, config or tickets, never from memory. When one option is what exists today, give it the mark \`current\`.
- **Offer real alternatives.** Two to six options per choice that differ in a way the user cares about. Drop an option you would never build.
- **Split independent questions.** Each \`choices\` entry is one decision with its own \`prompt\`; ask several related decisions about one design in one call, up to eight. Set \`multiSelect\` on a choice only when the user may pick more than one option.

## The call

- \`title\`: the thing being designed, in a few words.
- \`summary\`: for a reader who was not following: what is being designed, where it lives in the product, what it is for, and what these choices decide.
- \`css\`: styles every mock shares, so the mocks differ only where the options differ.
- Per option:
  - \`title\` and \`what\`: what the option is, in plain words a user can judge without the mock.
  - \`mock\`: body HTML that draws this option the way it would really look, at the width it has in the product, with realistic sample content. One mock per option, and draw every option of a choice at the same size. Mocks follow html_render's theme and layout rules: theme variables, no page background, fluid widths, no network.
  - \`cost\`: what choosing it costs: build effort, risk, what it rules out or makes harder later. Give every option one, the recommended one too.
  - \`recommended\` with \`why\`: mark exactly one option per choice when you have a recommendation, and say in its \`why\`, in a sentence, why it wins. Leave \`recommended\` off when you have none.
  - \`marks\`: up to three short labels shown on the option, such as \`current\` or \`fastest\`. Never use a mark to recommend.

Check a mock before you ask: run \`html_preview\` on \`<!doctype html><html><head><style>\` your css \`</style></head><body>\` the mock \`</body></html>\`, in dark and in light.

## After the answer

Apply the picked option exactly. When the user's note changes an option, treat the change as a new option: show it with a fresh \`design_ask\` beside the original, rather than building something they have not seen. Ask in prose only about what the options could not express.
`;
