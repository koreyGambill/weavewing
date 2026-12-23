---
name: test-weave-app
description: Test Weavewing's web and desktop UI through its browser automation tools against isolated development state. Use for browser verification, browser pairing recovery, and test fixtures. Use test-weave-mobile for native mobile verification.
---

# Test Weave web and desktop

For shared desktop/web UI on a Mac, prefer the native desktop app. For browser-specific
behavior or when the native app is unavailable, use Weave’s browser automation tools. Follow the recovery steps
below before declaring it unavailable. Do not install or switch to another
automation system. For native mobile testing, use
[test-weave-mobile](../test-weave-mobile/SKILL.md).

## Start the app

Reuse this task's healthy dev server. Otherwise run `vp run dev` from the
repository root and retain its terminal session. Use the worktree's ignored
`.weave` state and read the actual ports and pairing URL from the dev-runner output.
Never run against `~/.weave/userdata` or `~/.t3/userdata` (an install that hasn't run `weavewing migrate-home`), or set `VITE_HTTP_URL` or `VITE_WS_URL`.

Test with meaningful project and thread data. Read
[references/sqlite-fixtures.md](references/sqlite-fixtures.md) only when
inspecting or seeding SQLite. Stop the test server before direct fixture writes.

## Drive the native macOS app

Run `vp run dev:desktop` in the isolated worktree and retain its terminal session.
Wait for the dev runner to create the main window. Use Computer Use to bind
`apps/desktop/.electron-runtime/Weavewing (Dev).app` by its absolute path in that
worktree, since other worktrees may share a display name and bundle identifier.
Use the accessibility tree or screenshots to locate controls, exercise the
changed flow, and capture its rendered state in the native window.

## Drive agent turns for free

Do not spend a paid model to see a turn render. `vp run dev` registers the
`Replay (dev)` provider, which replays recorded turns with simulated streaming
through the real adapter and orchestration. Its models are scenarios:
`showcase` covers thinking, a plan, tool calls, an approval, and markdown.
Press `Ctrl+Alt+Shift+R` for a picker (GNOME takes that key for screen
recording), call `window.weavedev.replay("showcase")`
with `preview_evaluate`, or run
`node apps/server/src/bin.ts thread start --base-dir .weave --provider devReplay --model showcase <project> "go"`.
When the test needs real provider behavior, use that provider's cheapest
model, such as Haiku for Claude or Luna for Codex.

## Drive a browser tab

Call `preview_status`. If no tab can be automated, call `preview_open`, including
when status reports `available: false` or `tabId: null`. Status can report
unavailable simply because no tab exists yet; opening a tab needs no user action.
Stop verification and explain the blocker only if the tools are absent or
`preview_open` reports unavailable or fails.

Navigate to the complete startup pairing URL once with
`preview_navigate`, press **Connect** on the page it opens, then use
`preview_snapshot` and Weave's interaction tools.
If the token was consumed or expired, run `node apps/server/src/bin.ts pair`
for a fresh one. Keep using the same tab.

## Verify and retain

Exercise the affected flow and capture the state that proves it works.

When handing a tab to the user, explicitly request `open: true` and check
`preview_status` for its tab ID after navigating. `available: true` means the
agent can drive the tab. Confirm `visible: true` before saying the page is
visible in the user's workspace. If the tab remains hidden or its placement
is unclear, give the user a direct development link they can open in a Browser
tile or a regular browser.

For a remote handoff, start with `vp run dev --share` and give the user a
fresh complete pairing URL that you have not consumed. Keep other credentials
out of screenshots, commits, and replies. Leave the server and test state
running while the user inspects or iterates. Stop only processes you started,
using retained terminal sessions or captured PIDs.
