export const designChoices = `# Design choices

\`design_ask\` asks visual questions: each \`choices\` entry becomes an ordinary numbered question, like one from \`question_ask\`, whose options show as picture tiles. Use it whenever the options differ visibly: layouts, flows, visual styles, or approaches and plans drawn as small sketches. Use \`question_ask\` when the options would look alike, such as mocks that differ only by a label, and a page from the \`pages\` topic when the user should tune, rank or mark something up rather than pick.

## What the user sees

Each choice is its own question card, numbered Q like any other: its \`prompt\` as the title and its \`details\` under it. The options are tiles side by side: the option's mock as a picture, then its \`title\` and its \`what\` as one line, with a Recommended badge on the option you recommend. A click on a tile picks it, and a corner button opens the mock large, stepping through the options. Every option's \`cost\` and \`why\` sit together under one "Cost and reasoning" disclosure, closed until the user opens it. The user can add a note and puts the answer in the composer; nothing reaches you until they send it. Answers arrive like \`question_ask\` answers, one per question.

## Before you ask

- **Read the real state.** Take the current design, values and constraints from the code, config or tickets, never from memory. When one option is what exists today, give it the mark \`current\`.
- **Offer options that look different at a glance.** Two to six per question that differ in a way the user cares about. Put the difference in the mock, not in the prose. Drop an option you would never build.
- **One decision per question.** Each \`choices\` entry has its own \`prompt\`, up to eight per call. Nothing is shared between the cards, so each \`details\` says in a sentence or two what is being designed, where it lives and what this question decides. Set \`multiSelect\` only when the user may pick more than one option.

## The call

- \`css\`: styles every mock shares, so each mock is a few lines and the mocks differ only where the options differ.
- Per option:
  - \`title\`: a few words.
  - \`what\`: one short line under the picture, under about 80 characters.
  - \`mock\`: body HTML that draws the option as a small picture with realistic sample content. A tile is about 180 to 300 px wide and shows the top 144 px; the expanded view shows the whole mock up to about 850 px wide. Draw the part that differs so it reads at tile size, and draw every option of a question at the same size. Mocks follow html_render's theme and layout rules: theme variables, no page background, fluid widths, no network.
  - \`cost\`: one sentence on what choosing it costs: build effort, risk, or what it rules out later. Give every option one, the recommended one too.
  - \`recommended\` with \`why\`: mark exactly one option per question when you have a recommendation, and say in one sentence why it wins. Leave \`recommended\` off when you have none.
  - \`marks\`: up to three short labels shown on the tile, such as \`current\` or \`fastest\`. Never use a mark to recommend.

## Drawing small

A tile needs only a few shapes. Define them once in \`css\`:

- **Bars and meters**: a track \`div\` with \`background: var(--border)\` holding a fill at a percentage width or height, colored \`var(--primary)\`, \`var(--success)\`, \`var(--warning)\` or \`var(--destructive)\`.
- **Layout blocks**: boxes with \`border: 1px solid var(--border)\` and \`background: var(--secondary)\` in a flex or grid, standing for panels, sidebars, lists and headers. A line of text can be a short rounded bar.
- **Chips and buttons**: short rounded spans with their real labels.
- **A frame**: a narrow rounded box for a phone, or a bordered panel with a title strip, holding the blocks.

Check a mock before you ask: run \`html_preview\` on \`<!doctype html><html><head><style>\` your css \`</style></head><body>\` the mock \`</body></html>\` at 240 px wide, in dark and in light.

## After the answer

Apply the picked option exactly. When the user's note changes an option, treat the change as a new option: show it with a fresh \`design_ask\` beside the original, rather than building something they have not seen. Ask in prose only about what the options could not express.
`;
