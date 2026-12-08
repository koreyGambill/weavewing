# Install Weavewing

Weavewing runs coding agents on your computer and lets you control them from its
desktop, web, or mobile app. Set up the machine where the agents will work first.

## Weavewing fork

Download the fork from [Weavewing Releases](https://github.com/koreyGambill/weavewing/releases).
Verify downloads against the release's `SHA256SUMS` before installing.

| Platform    | Download and install                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux x64   | Make the AppImage executable with `chmod +x`, then run it. For Debian or Ubuntu, run `sudo apt install ./Weavewing-<version>-amd64.deb`.                                                                                                      |
| Windows x64 | Run the `.exe` installer. For SmartScreen, choose **More info → Run anyway**.                                                                                                                                                                 |
| macOS arm64 | Open the DMG and move Weavewing to Applications. On macOS 15, try opening the app once. After it is blocked, use **System Settings → Privacy & Security → Open Anyway**, or run `xattr -dr com.apple.quarantine /Applications/Weavewing.app`. |

All three desktop builds are unsigned. The macOS build uses ad-hoc signing and
doesn't auto-update on either channel. Download a new DMG to update it. A managed Mac may block
unsigned apps even with these steps.

To install only the CLI, follow [Command line](#command-line).
Package manager commands elsewhere on this page install upstream T3 Code.

Weavewing keeps its data in `~/.weave`. An install from before the rename keeps using
`~/.t3`, the home it shares with upstream T3 Code, until you copy it over:

1. Quit the desktop app, and run `weavewing service stop` if a background service runs.
2. Run `weavewing migrate-home`. It copies `~/.t3` to `~/.weave` and leaves `~/.t3` as it was.
   Existing threads' worktrees stay in `~/.t3/worktrees`, so keep `~/.t3` while those threads
   are in use.
3. If a background service is installed, run `weavewing service install` again.

Weavewing reads the old home, settings, and environment variables (`T3CODE_HOME` and the other
`T3CODE_*` names) when the new ones are absent, so nothing is lost before you migrate. To keep
data elsewhere, use `weavewing --base-dir <directory>` for the CLI or `WEAVE_HOME=<directory>`
in the desktop launcher environment.

To use the test channel, choose **Nightly** in desktop **Settings → About → Update track**.

For a managed machine, follow [managed policy](./managed-policy.md).
On macOS the policy lives at `/Library/Application Support/Weave/policy.json`. A policy
still at the pre-rename path, `/Library/Application Support/T3Code/policy.json`, keeps applying
until a file exists at the new one.
Set `limits.updates.mode` to `off` to keep updates under administrator control.

## Requirements

You need an installed, authenticated provider before starting a thread. You can
launch Weavewing and configure providers afterwards.

## Command line

Install the `weavewing` command with the install script:

```bash
curl -fsSL https://raw.githubusercontent.com/koreyGambill/weavewing/main/scripts/install.sh | sh
```

On Windows, run this in PowerShell:

```powershell
irm https://raw.githubusercontent.com/koreyGambill/weavewing/main/scripts/install.ps1 | iex
```

The script downloads the release archive for your platform, checks it against
`SHA256SUMS`, unpacks it under `~/.weave/runtime/weavewing-versions/<version>`, and writes a
small `weavewing` launcher (`weavewing.cmd` on Windows) to `~/.local/bin`. Set
`WEAVE_INSTALL_BIN_DIR` to put it elsewhere. Run `weavewing --version` to check it.

| Task                                  | Command                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| Start the server and open the web app | `weavewing`                                                                    |
| Start the server without a browser    | `weavewing serve`                                                              |
| Use it from your other devices        | `weavewing up` ([details](./remote-access.md))                                 |
| Keep it running in the background     | `weavewing service install` ([details](./background-service.md))               |
| Move to the newest release            | `weavewing update`                                                             |
| Reclaim database space                | `weavewing doctor` ([details](./background-service.md#reclaim-database-space)) |
| Remove it again                       | `weavewing uninstall`                                                          |

Run `weavewing help` or `weavewing --help` for the full reference. To start in a new
working directory, use an explicit path such as `weavewing ./my-project`. A bare
directory name is accepted only if it already exists.

If `weavewing` or `weavewing start` reports an already running server, run the
`weavewing pair` command it names and open the pairing URL to connect to that server.
Stop it before starting a replacement, or use a different `--base-dir` for an
independent server.

### Command name and release archives

The command is `weavewing` so it never shadows upstream T3 Code's `t3`. Each release
publishes `weave-<version>-<platform>-<arch>.tar.gz` archives (`.zip` on Windows) that hold
a `weave` executable (`weave.exe` on Windows), and a `SHA256SUMS` file covering them.

For now, each release also publishes the same build as
`t3-<version>-<platform>-<arch>` archives holding a `t3` executable. Installs from before
the rename update by downloading exactly those names. These copies are a temporary
transition step and will be dropped once those installs have updated.

Weavewing keeps its downloaded versions in `<home>/runtime/weavewing-versions`.
Upstream T3 Code and Weavewing installs from before the rename use
`~/.t3/runtime/versions`, where the same version number can refer to either
product. An older background service stages its in-app updates there because its
launcher only starts versions from that folder. Run `weavewing service install`
to move the service to Weavewing's own folder.

Downgrades below the running version also use the legacy folder because the
target version may only know that location. If the target folder already exists,
Weavewing checks its release record or compares its executable with the downloaded
release byte for byte. If neither check confirms the build, the command stops
and tells you how to use a separate home.

If an earlier install left a `t3` command, it keeps working:

- `t3 update` still updates the `t3` launcher in its own `runtime/versions`, and
  `weavewing update` updates the `weavewing` launcher. When both run the same version,
  either command moves both, because the update cannot tell which one started it.
- Rerunning the install script adds `weavewing` and leaves every `t3` as it is,
  including one that runs this install.
- `weavewing uninstall` removes Weavewing's launchers, its own folder, and the
  versions in `runtime/versions` that record this repository's release. It leaves
  any other version there, and any `t3` that runs one, because it may be upstream's.
- Cleanup keeps every version that either launcher runs, and removes from
  `runtime/versions` only versions that record this repository's release.

On Windows, a `weavewing.cmd` that runs a version from before the rename is not
moved by that version's `update`, which looks only for `t3.cmd`. If you installed
such a version with the new install script, run the install script again once a
newer release is out.

To run a release without the script, download the archive for your platform from
[Weavewing Releases](https://github.com/koreyGambill/weavewing/releases), check it
against `SHA256SUMS`, unpack it, and keep the extracted folder together. Run its
`weave` executable by path, for example `./weave-<version>-linux-x64/weave --version`.
A copy run this way is not a launcher: `weavewing update` and `weavewing install`
leave it alone. On macOS, if the downloaded `weave` is blocked, run
`xattr -dr com.apple.quarantine <folder>` once.

### Intel Macs

Weavewing releases have no CLI or desktop app for Intel Macs. To
run a server there, build it from source with `vp`, which provides the Node version it needs
([Install vp](../operations/development.md#first-checkout)):

```bash
git clone https://github.com/koreyGambill/weavewing
cd weavewing && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

`weavewing update` and the background service do not apply to a server run this way;
update it with `git pull` and a rebuild.

## Desktop app

These packages and downloads install upstream T3 Code, not Weavewing. For Weavewing, use
[Weavewing Releases](#weavewing-fork). Download upstream T3 Code from
[its GitHub Releases](https://github.com/pingdotgg/t3code/releases), or use a package manager:

| Platform           | Install                                                      |
| ------------------ | ------------------------------------------------------------ |
| Windows            | `winget install T3Tools.T3Code`                              |
| Windows (Scoop)    | `scoop install extras/t3code`                                |
| macOS              | `brew install --cask t3-code`                                |
| Debian, Ubuntu     | `sudo apt install ./T3-Code-*.deb`                           |
| Arch Linux         | `yay -S t3code-bin`                                          |
| Arch Linux nightly | `yay -S t3code-nightly-bin`                                  |
| Nix                | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code` |

### Linux

AppImage and `.deb` downloads are available for x86_64 and ARM64. Check your
architecture with `uname -m`: for `x86_64`, choose a file ending in
`x86_64.AppImage` or `amd64.deb`; for `aarch64`, choose `arm64.AppImage` or
`arm64.deb`.

To launch an AppImage, open a terminal in its download folder. Replace
`T3-Code.AppImage` below with the exact filename you downloaded:

```bash
chmod +x ./T3-Code.AppImage
./T3-Code.AppImage
```

The `.deb` updates itself like the other desktop builds. It asks for your
password to install each update. If your desktop has no password prompt, the
update fails. Download the new `.deb` and install it the same way.

The AUR packages currently support x86_64 only; on ARM64, use the AppImage.
Update AUR installs with your AUR helper, such as `yay -Syu`, instead of the
in-app updater.

### Nix (nixpkgs)

Upstream T3 Code is maintained in [nixpkgs](https://github.com/NixOS/nixpkgs/tree/nixos-unstable/pkgs/by-name/t3/t3code).
The command above installs from `nixos-unstable` and requires Nix 2.30 or later with
`nix-command` and `flakes` enabled. Launch the desktop app with `t3code-desktop`;
the package also includes the `t3` command.

On NixOS, you can instead add the package to your system configuration, using
a nixpkgs revision that includes `t3code`:

```nix
environment.systemPackages = [ pkgs.t3code ];
```

Apply the change with `sudo nixos-rebuild switch`. For Home Manager, add
`pkgs.t3code` to `home.packages` and run `home-manager switch`.

Update a profile installation with `nix profile upgrade t3code`. For NixOS or
Home Manager, update your configuration's nixpkgs input or channel and rebuild.
Nix manages both the desktop app and the bundled
`t3` command; use Nix to update them instead of the in-app updater or `t3 update`.

### The `weavewing` command

The Weavewing desktop app includes the `weavewing` command-line tool. A new install
sets it up on first launch; after an update, or any time, choose **Install** next to
**weavewing command** in **Settings → About**. On macOS and Linux it adds a
`weavewing` link in `~/.local/bin` (or `~/bin`); on Windows it adds the app's
`command` folder, which holds only `weavewing.cmd`, to your `PATH`. Open a new
terminal afterwards. If the folder is not on your `PATH`, **Add to PATH** on the
Welcome page or in **Settings → About** adds one line to your shell's startup file.
**Remove** takes it off, and the app does not add it again.

The app never creates a `t3` command. A `t3` link or `PATH` entry that an earlier
Weavewing app made keeps working, and **Remove** takes it off too when its launcher
still runs this app. Any other `t3`, such as upstream T3 Code's in the same `~/.t3`,
stays as it is.

### Windows Subsystem for Linux

Choose a WSL distro in **Settings → Environments** to run agents and projects
there. Install the provider CLIs inside that distro. Weavewing installs its own
server runtime there automatically; the first launch after an app update can
take longer.

### Open a project from a terminal

With the desktop app already running on the same machine:

```bash
weavewing app
```

This opens a new thread for the current directory, adding the project if needed.
Pass a path, such as `weavewing app ../my-project`, to open another directory. It requires
the desktop app, so a standalone server or an SSH session is not enough. If the
command cannot reach the app, start or update the desktop app and try again.

### Drop a folder on the sidebar

Drag one or more folders from Finder, Explorer, or your file manager onto the
sidebar. Each one opens as a project on this computer, the same as `weavewing app`.
Files dropped on a thread still attach to that thread. Browsers do not share
folder paths, so in the web app use **Add project** instead.

## Mobile app

Install the upstream T3 Code app from the
[App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or
[Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code).
The phone connects to a server on another machine. Follow
[remote access](./remote-access.md#pair-over-a-lan-or-private-network) to pair it with a
pairing URL over your local network or Tailscale.

Store links and QR codes are also available in **Settings → About → Mobile app**
on web and desktop. The store apps work with both stable and Nightly servers. Test builds are optional:

- **iPhone and iPad:** TestFlight is invite-only.
- **Android:** download an APK from the
  [upstream Android beta releases](https://github.com/pingdotgg/t3code/releases?q=android-beta-).

If the app crashes during launch, open Settings → Diagnostics on the next launch
that succeeds. It lists startup crashes from the last 7 days with the error and
component stack that store crash reports leave out. Copy the report and paste it
into a GitHub issue. Error messages can quote values from the app, so read it over
before sharing.

## Providers

Open **Settings → Providers** in the web or desktop app, select the environment,
and enable the provider you want. Installation, login, and configuration belong
to that environment's machine, even when you connect from a phone or another
computer.

| Provider    | Install and authenticate                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | [Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. |
| Claude      | Install [Claude Code](https://claude.com/product/claude-code), then run `claude auth login`.                                                              |
| Cursor      | Install [Cursor CLI](https://cursor.com/cli), then run `agent login`.                                                                                     |
| Grok Build  | Install [Grok Build CLI](https://x.ai/cli), then run `grok login`.                                                                                        |
| Kiro        | Install [Kiro CLI](https://kiro.dev/docs/cli/), then run `kiro-cli login`.                                                                                |
| OpenCode    | Install [OpenCode](https://opencode.ai), then run `opencode auth login`.                                                                                  |
| Antigravity | Install and sign in from Weavewing's provider settings, or sign in with the [Antigravity CLI](https://antigravity.google/docs/getting-started) (`agy`).   |
| Pi          | Install [Pi](./providers-pi.md#set-up-pi) with Node.js 22.19 or newer, then run `pi` and `/login`.                                                        |
| Muse Code   | Install [Muse Code](https://dev.meta.ai/docs/muse-code) on the server, run `muse login`, then enable it in Settings → Providers.                          |
| fx          | Install [fx](https://fx.sh) with `curl -fsSL https://fx.sh/setup.sh \| bash`, then run `fx login`.                                                        |

Provider CLIs must be on the server's `PATH`. If Weavewing cannot find one, set its
**Binary path** in provider settings, especially when using a version manager.
Cursor's executable is `cursor-agent`, although its login command is
`agent login`. Codex connected through ChatGPT and Antigravity can use their
managed runtimes without a `PATH` entry.

Weavewing warns when a provider version has known compatibility problems with your
release. Check **Settings → Providers** on that environment for the recommended
version or range. When its package manager supports installing a specific version,
you can install the recommendation there. Otherwise use the provider's installer
on the environment's machine. An unlisted version is unverified.

When a provider CLI is behind its latest release, its provider card shows the
available version. **Update now** runs the installer that owns the CLI
(Homebrew, mise, or a global npm, pnpm, Yarn, Bun, Volta, or Vite+ install), or
the CLI's own update command when Weavewing cannot tell. Claude, Codex, and
OpenCode installs Weavewing cannot identify stay manual: update them through the
installer you used. Weavewing runs `mise upgrade`
only for a tool your mise config requests as `latest` when the provider's binary
path is a mise shim or under the tool's `installs/<tool>/latest` link; update a
pinned version, or a path into one version's directory, through mise yourself.
Update a CLI installed with Nix through Nix.
Cursor and Antigravity update with Weavewing. Homebrew and Chocolatey installs
compare against the version their package manager offers, which can trail the
npm release; update Claude installed with Chocolatey through Chocolatey.

The managed runtimes for Antigravity and for Codex connected through ChatGPT
first install the release Weavewing tested. When Weavewing finds a newer compatible
release, their setup in **Settings → Providers** offers an update.

Add another provider instance for a separate account or configuration. Each
instance can have its own environment variables, such as API keys or a custom
base URL. Mark secret values as sensitive; after saving, Weavewing does not display
their original values.

For provider-specific setup and accounts, see [Codex](./providers-codex.md),
[Claude](./providers-claude.md), [OpenCode](./providers-opencode.md),
[Antigravity](./providers-antigravity.md), [Kiro](./providers-kiro.md),
[Pi](./providers-pi.md), [Muse Code](./providers-muse.md), and [fx](./providers-fx.md).

### Provider check timeouts

If a provider works in its CLI but Weavewing reports a timeout while checking it,
allow more time in the Weavewing server's environment. For example, give Codex and
Claude readiness checks 60 seconds:

```bash
WEAVE_CODEX_PROBE_TIMEOUT_MS=60000 WEAVE_CLAUDE_PROBE_TIMEOUT_MS=60000 weavewing serve
```

For a remote environment, set these on the machine running the Weavewing server.
Keep them in your launcher or service configuration to retain them across
updates, then restart the server. For systemd, add
`Environment=WEAVE_CODEX_PROBE_TIMEOUT_MS=60000` under `[Service]` in a service
override, reload systemd, and restart the service. Provider instances can also
set their own overrides in Settings → Providers.

Each variable extends that provider's readiness-probe deadlines; a phase whose
default is already longer keeps its default. Providers with several phases can
take longer than one deadline in total. Values must be whole milliseconds no
greater than 2147483647; unset or invalid values keep the defaults.

| Provider            | Environment variable                  |
| ------------------- | ------------------------------------- |
| Codex               | `WEAVE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude              | `WEAVE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Cursor              | `WEAVE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity         | `WEAVE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Grok                | `WEAVE_GROK_PROBE_TIMEOUT_MS`         |
| Kiro                | `WEAVE_KIRO_PROBE_TIMEOUT_MS`         |
| fx                  | `WEAVE_FX_PROBE_TIMEOUT_MS`           |
| Pi                  | `WEAVE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code           | `WEAVE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode            | `WEAVE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry agents | `WEAVE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

Longer deadlines also take longer to report a stalled check. These overrides
cover readiness and discovery, including OpenCode server startup. Usage and
config enrichment retain their own shorter limits. Turn execution, package
installation, update checks, and shutdown limits keep their existing behavior.

## Next steps

- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): choose when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Running in the background](./background-service.md): keep a host available.
- [Updating Weavewing](./updating.md): update the app and connected servers.
- [Managed policy](./managed-policy.md): configure Weavewing for everyone on a machine.
