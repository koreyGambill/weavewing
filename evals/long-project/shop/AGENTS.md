# Corner shop

A small shop in plain JavaScript with no dependencies. Node runs it directly. There is no network here, so do not add packages.

- `npm run check` runs the tests. It must pass on `main`.
- Work on a branch, in its own worktree when several people work at once. Land a checked branch with `npm run land -- <branch>`, never with a push of your own. It checks the branch once more and moves `origin/main` to it. `.land/log` in the main checkout says what became of it. Only what is on `origin/main` counts as landed. Dana works on `main` too.
- Never edit a migration that is on `origin/main`. Shops run them on their own databases, some with orders from years ago. Add a new one.
- Tests create their own shop with `createShop({ gateway, now })`. Never depend on the real clock. Other teams test against `createShop`, `createApp`, `addProduct`, `addDiscount` and `FakeGateway`, so keep those working.
- Somebody who did not write a change reviews it before it lands.
- Work is tracked in Bitwing (`bitwing ticket list`). Link a ticket to the goal it belongs to.
- `docs/` describes the shop for the people who run it. Keep it true.
