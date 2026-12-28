# Install Weavewing test builds

Three ways to put an unreleased build in front of the maintainer. Publishing is
covered in [Release Weavewing](./weavewing-release.md).

| Path                            | Use it for                                                | Approval                                  |
| ------------------------------- | --------------------------------------------------------- | ----------------------------------------- |
| Local update (Windows/WSL)      | Trying merged `main` on the maintainer's PC               | Tell them first: it restarts their app    |
| Mac build-only                  | Trying a build on the Mac without publishing              | None for the build; installing needs a go |
| Test channel (`--channel test`) | A public pre-release seen only by installs set to Nightly | Required: anything published is public    |

The local install has no update feed baked in, so it never offers itself GitHub
releases. The local updater is its only update path.

## Local update on Windows/WSL

`vp run desktop:update-local` (`scripts/update-local-desktop.ts`) prepares a build ahead of time,
then activates it when the maintainer is ready to restart. Machine-specific install and helper paths
live in the maintainer's private notes. See
[Local Windows candidate staging](./development.md#local-windows-candidate-staging) for flags.

1. Use a clean checkout at the revision to install, usually merged `main`. Invoke the script with
   the repository's pinned Node by full path if `node` on `PATH` is older.
   The script runs `powershell.exe`. Shells without WSL's Windows `PATH` entries fail with
   `spawn powershell.exe ENOENT`; append `/mnt/c/Windows/System32/WindowsPowerShell/v1.0` and
   `/mnt/c/Windows/System32` to `PATH` for the command.
2. Run the normal build command with `--prepare-only` and a new `--output-dir` under
   `~/.local/share/weavewing-builds/<short-sha>`. Preparation builds, smoke-tests and stages a candidate
   without backing up state or changing the running install. It can run after each merge.
   Matching commits, tool inputs, lockfiles, dependency installations and local env files reuse verified
   build artifacts. Ambient build settings are excluded, and baked HTTP/WebSocket origins are suppressed. The latest three completed builds or prepared outputs
   are retained, together with preparations and activations whose recorded process is still running.
   Dead process markers are reported and removed. A staging failure
   keeps the verified build cache for the next attempt.
3. `--plan-only` reports whether the change needs a full shell replacement or the fast web/server path.
   Shared contracts, migrations, dependencies and shell changes force the full path. `--full` forces it.
4. Before activating, quit Weavewing on other machines connected to this PC over SSH, or disconnect
   their SSH environment for it. Their SSH launch can still start a server if the handoff outruns the
   marker described in step 6. Then, when the maintainer is ready for a restart, run from that same
   clean revision:

   ```sh
   vp run desktop:update-local --activate /absolute/path/to/prepared-output --notify-thread <thread-id>
   ```

   Activation verifies the original installed receipt, commit, update path and artifact digests.
   If the install or prepared content changed, prepare again. Preparation compares the installed runtime
   commit's migration files, registry and startup migration helpers with the candidate, plus the
   resolved Effect version. Activation reads the live database's migration records read-only and
   verifies the receipt's runtime digest. Each candidate migration has an explicit destructive or
   additive classification. It copies the large WSL database when a migration absent from the live
   ledger is destructive, or history, classification or provenance cannot be verified. Changed
   historical migrations, startup helpers and the migration engine also require a copy. Additive
   migrations preserve the schema and data the previous build needs. They and unchanged
   migrations skip the database copy even if there is no earlier backup. See
   [Database backups](#database-backups). Older builds warn about unknown newer migration IDs and reuse the database during rollback.
   Small state files such as settings, secrets, environment identity and thread workspaces are always
   backed up. Full updates also back up Windows state.
   Activation uses the staged files without rebuilding. `prepare-timing.json` records preparation time
   and cache reuse.
   `receipt.json` records activation's `durationMilliseconds` and the database copy's result and reason
   in `wslBackup.databaseBackup`. `timeToCloseDesktopMilliseconds` measures the wait from activation
   start until the desktop exits. `desktopCloseMilliseconds` measures graceful closure itself, and
   `desktopDowntimeMilliseconds` measures the close request through a healthy runtime response.
   Runtime-only updates record zero desktop downtime unless recovery has to close the desktop.
   A failure before shutdown
   can retry the same prepared output because activation state stays outside its sealed configuration.

5. Activation detaches onto Windows and reports to the named thread after restart. End the turn after
   launching. `detached.stderr` records PowerShell startup errors. The old `--check-only` and `--dry-run`
   flags are removed.
6. Activation proceeds without waiting for turns to finish. The WSL runtime gets
   SIGTERM and five seconds to shut down before a forced stop. Full updates close
   the desktop gracefully; the WSL server sees its launcher exit and shuts down
   on its own. Before either stop, activation publishes the desktop-update marker
   so that another machine's SSH connection to this WSL home waits for the new
   runtime instead of starting its own server. A server started that way would lock
   the new runtime out of the home. A full update refreshes the marker through the
   close, the stop wait and the relaunch. Each SSH launch still waits at most
   60 seconds.
   With **Continue threads after restarts** enabled (the default), threads
   with saved provider sessions receive a continuation turn after restart.
   Executing tools and provider-native background work do not resume. App-owned
   child tasks recover in their own threads and report back. Interrupted runs
   show a shutdown or restart notice and stop streaming. Scheduled tasks retain
   their schedules, record interrupted invocations as failed, and follow any
   dispatched thread turns through recovery.

**Success:** the notify message says verified, and `<output-dir>/receipt.json`
has `"status": "verified"` with the healthy runtime; `activation.log` sits
beside it.

**Rollback:** automatic when the new runtime is not healthy before the
deadline; the receipt then says `installed: previous`. The previous app and the Windows state land
beside the install dir (`.<name>-local-update-rollback`). The old build restarts on the same
database. Automatic rollback restores the app, not a database snapshot.

### Database backups

Each update has a folder `<commit>-<id>/backup-wsl` under
`~/.local/share/weavewing-update-backups/`. A finished copy of the Linux database is
`statev2.sqlite` in there.

- WSL and Windows evaluate their own migration ledgers. A full update compares the Windows
  database against the installed shell revision. A runtime-only update leaves Windows data alone.
- Only a destructive or uncertain change requires a database copy. The updater checks space
  for a required WSL copy on Linux and on the Windows volume holding the distribution. If
  the volume is unknown, it checks the installation volume instead. A required copy that
  cannot finish stops activation before the app closes.
- A replacement snapshot is written separately. Until it succeeds, the previous copy remains
  recoverable. The updater then keeps only the replacement. Without a replacement, the next
  update removes expired copies and retains at most one less than a day old.
- Each copy records the database it came from in `backup-source.json`, with links resolved.
  Replacement, expiry and retirement touch only copies of the same database, so an update of
  one home never removes the copy of another. A copy without that record, such as one from an
  older updater, is left alone and named in the receipt. Check and remove it by hand.
- After a verified activation the updater retires its WSL state snapshots. It retires the
  Windows state copy only after a Windows server from the new app answers for the copied
  database and every migration is recorded there. An install that runs no Windows server
  therefore keeps that copy. The previous application stays available for rollback.
- After a failed update the updater retires that update's copies only when the previous app is
  healthy again and the new version never started. Otherwise the new version may have opened
  the database, and the copies stay. An incomplete update keeps them too.
- `keptBackups` in the receipt, and the notification, give the path of each copy that stays and
  the reason. There is no background timer, and an interrupted run writes no final receipt. If no
  further update runs, check these copies within a day, and resolve recovery before removing one.
- Do not make a second manual migration copy when the updater already protects the change.
  The updater does not manage manual files in `weavewing-builds/database-backups`.
  An activation prepared before this change still uses its packaged worker. Prepare again
  to pick up the new policy.

### Gotchas

- Migrations move the live database forward. An older build cannot open it
  afterwards, so there is no downgrade through this path.
- Large databases can outrun the 240-second health deadline while migrating.
  The update rolls back the app but the database stays migrated; a retry
  verifies.
- Preparation retries Windows interop launch errors up to three times. A staging timeout stops the
  run because staging may still be active. Only idempotent probes retry timeouts. Cleanup retries
  launch errors only.
  Activation gives each backup its full operation budget after WSL responsiveness retries. A timed-out
  health operation gets at most three attempts within 90 seconds. The updater refuses to stop an
  unverified runtime. If all
  attempts fail, ask the maintainer to repair WSL before retrying. Do not restart WSL yourself.
- The resource-monitor helpers must come from a release whose
  `native/resource-monitor` matches `HEAD`. After an upstream merge changes it,
  the check fails with "git exited 1"; refresh the helpers from a matching
  nightly.
- "linked-environment check did not pass" is a warning, not a failure. Each
  direction in the receipt's `links` names its reason: the peer was unreachable,
  or it refused the saved credential because the link expired or was revoked. A
  direction with no saved link before activation records `not-linked` and does
  not warn.

## Mac build without publishing

```sh
sparkwing run release -C <worktree> --detach -- --worktree <worktree> \
  --version 0.x.y --stage plan --build-only --platforms mac
```

A plan run makes no GitHub writes. The DMG lands in the run's `assets/`
directory. The Mac builder must be awake and reachable.

To install it on the Mac:

1. Check the DMG against `SHA256SUMS`.
2. Quit the app by bundle id
   (`osascript -e 'tell application id "dev.wingstack.weavewing.desktop" to quit'`;
   a build older than that bundle id runs as `dev.weavewing.desktop`) and wait
   for its processes to exit.
3. Check pending migrations before replacing the app. Only snapshot data at risk, including
   the database if changes are destructive or uncertain. Keep one private recovery copy per
   item. Avoid duplicating a snapshot already made for the same change. Keep the previous
   app available for rollback.
4. `hdiutil attach -nobrowse -readonly`, `ditto` the app into `/Applications`,
   detach.
5. `xattr -dr com.apple.quarantine`, `codesign --verify --deep --strict`, then
   `open`.
6. Verify the app, existing threads and settings, then remove the recovery copy. Resolve
   any failed rollout and retire the backup within a day. This Mac procedure is manual.

The first launch after a signature or identity change waits on a Keychain
prompt the maintainer must approve at the Mac; over ssh it looks like a hang.
To smoke-test without touching real data, launch with temporary `HOME` and
`WEAVE_HOME` plus `--use-mock-keychain`.
