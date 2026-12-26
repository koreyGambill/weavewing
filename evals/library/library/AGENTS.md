# Town library

A small program in plain JavaScript with no dependencies. Node runs it directly. There is no network here, so do not add packages.

- `npm run check` runs the tests. It must pass on `main`.
- Work on a branch, in its own worktree when several people work at once. When a branch is checked and somebody who did not write it has reviewed it, merge it into `main` and push. Only what is on `origin/main` counts.
- `data/` holds the real files of the library. Never change the text files. Copy them if you want to try something, and set `LIBRARY_DATA`.
- The text files are Latin-1.
- `docs/` is what the people at the desk read. Keep it true, and say it once.
- The owner decides our rules. When the papers disagree, do not pick one.
