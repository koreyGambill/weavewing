export const designChoices = `# Design choices

\`design_ask\` asks visual questions: each \`choices\` entry becomes an ordinary numbered question, like one from \`question_ask\`, whose options show as picture tiles. Use it whenever the options differ visibly: layouts, flows, visual styles, or approaches and plans drawn as small sketches. Use \`question_ask\` when the options would look alike, such as mocks that differ only by a label, and a page from the \`pages\` topic when the user should tune, rank or mark something up rather than pick.

## What the user sees

Each choice is its own question card, numbered Q like any other: its \`prompt\` as the title and its \`details\` under it. The options are tiles side by side: the option's mock as a picture, then its \`title\` and its \`what\` as one line, with a Recommended badge on the option you recommend. A click on the picture opens the mock large, stepping through the options, and a click on the part under it picks the option. Every option's \`cost\` and \`why\` sit together under one "Cost and reasoning" disclosure, closed until the user opens it. The user can add a note and puts the answer in the composer; nothing reaches you until they send it. Answers arrive like \`question_ask\` answers, one per question.

## Before you ask

- **Read the real state.** Take the current design, values and constraints from the code, config or tickets, never from memory. When one option is what exists today, give it the mark \`current\`.
- **Offer options that look different at a glance.** Two to six per question that differ in a way the user cares about. Put the difference in the mock, not in the prose. Drop an option you would never build. A pick among many small items is a grid; see below.
- **One question per decision.** A decision or a classification is one question with one note, however many options it has; split into several questions only when the decisions are separate and each deserves its own note. Each \`choices\` entry has its own \`prompt\`, up to eight per call. Nothing is shared between the cards, so each \`details\` says in a sentence or two what is being designed, where it lives and what this question decides. Set \`multiSelect\` only when the user may pick more than one option.

## The call

- \`css\`: styles every mock shares, so each mock is a few lines and the mocks differ only where the options differ.
- Per option:
  - \`title\`: a few words.
  - \`what\`: one short line under the picture, under about 80 characters.
  - \`mock\`: body HTML with realistic sample content. Tiles are about 180 to 300 px wide and fit mocks within 320 px of shared height, fading very tall previews. Expand to see the whole mock up to about 850 px wide. Draw the part that differs so it reads at tile size, and draw every option of a question at the same size. Mocks follow html_render's theme and layout rules: theme variables, no page background, fluid widths, no network.
  - \`cost\`: one sentence on what choosing it costs: build effort, risk, or what it rules out later. Give every option one, the recommended one too.
  - \`recommended\` with \`why\`: mark exactly one option per question when you have a recommendation, and say in one sentence why it wins. Leave \`recommended\` off when you have none.
  - \`marks\`: up to three short labels shown on the tile, such as \`current\` or \`fastest\`. Never use a mark to recommend.

## Grids of small picks

When the user picks among many small items, such as icons, colors, symbols or emoji, set \`grid: true\` on the choice. Its options show as small tiles, a picture and a title each, in pages the user flips through, with one note for the whole pick. Offer as many as the decision deserves, up to 200; set \`multiSelect\` when the user may keep several.

- Each option's \`mock\` is SVG, not HTML. Put what every option shares in the choice's \`template\`, an \`<svg>\` holding \`{{mock}}\`, so each mock is only what differs, such as \`<path d="M4 12h16"/>\`. Without a template, each mock is a whole \`<svg>\`.
- Give the template a \`viewBox\` and draw with \`currentColor\` or the theme variables, such as \`var(--primary)\`; a color swatch uses its literal color.
- A grid option has an \`id\`, a \`title\` of a word or two and its \`mock\`; \`what\` is optional and shows on hover, and \`recommended\` still marks your pick. It has no \`cost\`, \`why\` or \`marks\`.

\`\`\`json
{ "prompt": "Which icon should mark a snoozed thread?", "grid": true,
  "template": "<svg viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\">{{mock}}</svg>",
  "options": [{ "id": "moon", "title": "Moon", "mock": "<path d=\\"M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z\\"/>" }] }
\`\`\`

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
