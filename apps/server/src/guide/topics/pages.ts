export const pages = `# Inline pages

An inline page is a small HTML page shown in the thread with \`html_render\`. Use one when prose would be slow or lossy: many options, anything the user must see, options side by side, a value judged by eye, or a place the user would point at. A yes or no, or a choice between two short options, stays in prose.

## Every page

- **Open with a summary.** Two or three sentences at the top for a reader who was not following: what this is, what it is for, and what you want from them. Never make the reader work out the question from the controls.
- **Write a full document**: \`<!doctype html>\`, \`<html>\`, \`<head>\` with an inline \`<style>\`, \`<body>\`, and any \`<script>\` inline. Nothing loads from the network.
- **Work in light and dark.** Color only through the theme variables html_render lists (\`var(--foreground)\`, \`var(--border)\`, \`var(--primary)\` and so on), never fixed colors. Check with \`html_preview\` in \`appearance: "dark"\` and again in \`"light"\`.
- **Fit the column.** Follow html_render's layout rules: no page background or outer card, fluid widths, no \`vh\` or \`height: 100%\`. Make it work from 360 to 1100 px wide, by touch and keyboard as well as the mouse.
- **Check, then show.** Run \`html_preview\`, look at the screenshot and console, fix what is broken, then \`html_render\` with its \`contentHeight\`. The preview shows only the first state, so keep the page correct before any click.
- **Reply with what the page does not say**: what to do on it, and any caveat. Do not describe the page.

## When the user answers on the page

A page cannot send a message or act for the user. It adds answers to their composer:

1. A button or control calls \`weave.answer(text)\`. The text appears in the composer as a chip the user can edit or delete, and nothing reaches you until they send. Several calls make several chips, so call it once per answer, from a click; a call within a second of the last is refused.
2. Keep each answer short and self-describing, starting with the page's name, so it reads on its own in the thread: \`Palette: Harbor\`, \`Card radius: 12px\`.
3. \`weave.answer\` returns a promise. Say "Added to your message" when it resolves; if it rejects, as on a page opened on its own, show the error and the answer as selectable text.

Never label a button Submit or Send, and never wait for a page to report back. Apply exactly what the user sends; ask in prose only about what the page could not express.

## Patterns

| Pattern | Reach for it when | The result text |
| --- | --- | --- |
| Pick from a list | Choosing one or a subset from many: keep or cut items, icons, colors | \`section: a, b, c\`, then \`note:\` |
| Compare options side by side | Two to six approaches the user must see together | \`<Name>: B\`, then \`note:\` |
| Rank or sort | Ordering priorities, or sorting items into buckets such as now, later and never | \`rank: c, a, b\`, or one \`bucket: a, b\` line per bucket |
| Tune | A value easier to judge by eye than to name: radius, spacing, blur, timing | \`<Name>: radius=12px, shadow=on\`, then \`note:\` |
| Mark up a mock | The user should point at places on a mock or screenshot | One \`1 (34%, 12%, on "Save"): comment\` line per pin |
| Read-only page | Showing, not asking: a chart, diagram or timeline | None; ask any question in prose |

- **Pick from a list.** Read the real options from their source, never from memory. Existing items start selected and carry a "current" tag, so the page edits what is there. Mark your recommendation with a badge, but never preselect it unless it is the current state.
- **Compare options side by side.** One card per option, drawn the way it would really look at its real width, with realistic content. Give each its cost and the recommended one its reason. Build the cards from one shared helper so they differ only where the options differ. When the decision is a design the user picks between, prefer \`design_ask\` where it is listed; see the \`design-choices\` topic.
- **Rank or sort.** One row per item with Up and Down buttons, or a segmented control per item for its bucket. Buttons work by touch and keyboard where drag and drop does not.
- **Tune.** Range inputs, toggles and selects over a live preview. Start every control at the product's current value and show that value as "current", so the user can return to it.
- **Mark up a mock.** A click on the mock or image drops a numbered pin and opens a comment box. Put \`data-name\` on the parts of a mock the user may point at, so each line names the part it sits on; percentage coordinates locate pins on an image. In a full-access thread, a local image named by its absolute path is inlined.
- **Read-only page.** No answer button. Give charts fixed pixel heights.
`;
