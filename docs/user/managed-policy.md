# Managed policy

A managed policy lets an administrator configure Weavewing for every user on a machine. It sets
defaults and locks for settings, and limits such as the broadest permission mode or which
providers may run. The Weavewing server on the machine enforces it for every app that connects:
the desktop app, a browser, or the mobile app.

## Roll out a policy

1. Write the policy as JSON, starting from the [example](#write-a-policy).
2. Run `weavewing policy check policy.json`. It prints what the policy will do, or what is wrong with it.
3. Deploy the policy to each machine with your device management tool, in
   [one of the supported places](#where-the-policy-goes).
4. Restart Weavewing on the machine. The server reads the policy only when it starts.
5. Run `weavewing policy show` on the machine to
   [check what the server loaded](#check-what-the-server-loaded).

The desktop app includes the `weavewing` command; see [The `weavewing` command](./install.md#the-weavewing-command).

## Write a policy

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "supportUrl": "https://it.example.com/weave",
  "settings": {
    "defaultRuntimeMode": { "value": "approval-required", "locked": false },
    "enableAgentBrowserAccess": { "value": false, "locked": true }
  },
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop", "local-browser"],
    "telemetry": false
  }
}
```

`schemaVersion` and `organization` are required. Users see the organization's name in Settings
and beside each control the policy locks, with a link to `supportUrl` if you set one. [`settings`](#settings)
sets defaults and locks, and [`limits`](#limits) restricts what Weavewing may do.

Every user on the machine can read the policy, so do not put credentials in it.

## Where the policy goes

Use one of these per machine:

| OS      | Native policy                                                                                     | Policy file                                      |
| ------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| macOS   | Configuration profile for `dev.wingstack.weavewing`                                               | `/Library/Application Support/Weave/policy.json` |
| Windows | Group Policy template, or a `Policy` JSON value (both under `HKLM\SOFTWARE\Policies\Weave\Weave`) | `C:\Program Files\Weave\policy.json`             |
| Linux   |                                                                                                   | `/etc/weave/policy.json`                         |

Policies deployed before the Weave rename keep applying. When nothing is at the path, key, or
domain above, Weavewing reads the old one: `/Library/Application Support/T3Code/policy.json`,
`C:\Program Files\T3Code\policy.json`, `/etc/t3code/policy.json`, the
`HKLM\SOFTWARE\Policies\T3Tools\T3Code` key, or a profile for `com.t3tools.t3code`. Once
something exists at the new location, the old one is ignored, so move a policy in one step.
An old profile and a policy file at either path still count as two sources.

Weavewing does not merge sources. If a machine has both a native policy and a policy file, Weavewing
refuses to start until you remove one.

**Policy file.** Copy the JSON to the path for the OS. Make it and its folder writable only by
administrators.

**macOS configuration profile.** Add a custom settings payload for the preference domain
`dev.wingstack.weavewing`. The payload's keys are the policy's top-level keys (`schemaVersion`,
`organization`, `supportUrl`, `settings`, `limits`); JSON objects become dictionaries and lists
become arrays. To make the payload from a policy file you checked, run
`plutil -convert xml1 -o dev.wingstack.weavewing.plist policy.json` and upload the result, or run
`weavewing policy templates <directory> --policy policy.json` to write a complete
`macos/weave.mobileconfig`. Install it as
a device profile, since Weavewing ignores user profiles, and deploy only one profile for this domain.
A profile cannot hold `null`, so use a policy file if a setting's value must be `null`.

**Windows Group Policy.** Run `weavewing policy templates <directory>` and copy
`windows/weave.admx` and `windows/en-US/weave.adml` into your `PolicyDefinitions` folder or
central store, or import them into Intune. The policies appear under Computer Configuration >
Administrative Templates > Weavewing. Set **Organization** whenever you set any other policy there.
Locks and provider fields go in the two JSON policies, as the same objects a policy file would hold.
Machines pick up a change at the next Group Policy refresh; run `gpupdate /target:computer /force`
to apply it now, then restart Weavewing.
Setting **Allow Tailscale Serve**, **Allow webhook tasks**,
**Allow importing browser cookies**, or **Allow usage data** to **Disabled** turns that feature off.
Setting any other Weavewing policy to **Disabled** restricts nothing, the same as **Not Configured**.

**Windows registry value.** Instead of the template, set the `Policy` value (`REG_SZ`) to the whole policy as one line of JSON,
from Group Policy Preferences or an Intune script. Weavewing reads it through the Windows registry
API, so it works where registry tools such as `reg.exe` are blocked for users. Use one or the other:
Weavewing refuses to start when the key holds both a `Policy` value and the template's settings. In
PowerShell, as an administrator:

```powershell
$json = (Get-Content -Raw -Encoding UTF8 policy.json) -replace '\r?\n\s*', ''
New-Item -Path HKLM:\SOFTWARE\Policies\Weave\Weave -Force | Out-Null
Set-ItemProperty -Path HKLM:\SOFTWARE\Policies\Weave\Weave -Name Policy -Value $json -Type String
```

## Check what the server loaded

Run `weavewing policy show` as the user who runs Weavewing. It prints the installed policy and its
fingerprint, then says whether the running server loaded that policy or an older one. The server
reads the policy only when it starts, so "Restart Weavewing to apply the installed policy" means it
still enforces the old one. In Settings, users see that your organization manages the environment,
and each locked control shows **Managed by**.

## Change or remove a policy

After you deploy, change, or remove a policy, restart the Weavewing server on the machine: quit and
reopen the desktop app, or run `weavewing service restart` for the
[background service](./background-service.md). Reconnecting a phone or browser does not reload the
policy.

To remove a policy, delete the file, remove the profile, set the Group Policy settings to
**Not Configured**, or delete the registry value, then restart
the server. Users get back the settings they had chosen, since Weavewing never writes policy values
into them.

## When Weavewing refuses to start

Weavewing refuses to start rather than run with a policy it cannot fully enforce. That includes a
policy it cannot read or parse, a setting it does not know, a value of the wrong type, a key this
version does not support, or a machine with both a native policy and a file. The error names where
the policy came from and what is wrong.

`weavewing policy check` catches the same problems in a JSON file. For a profile or registry value, check
the JSON before you convert it. For the Group Policy template, check a complete policy file that
holds the same settings, then paste its `settings` and `limits.providers.instances` objects into the
two JSON policies. A policy written for a newer version can use keys an older one
cannot enforce, so upgrade Weavewing before you deploy a policy that uses them.

## Settings

Each key under `settings` is a setting's path in the server's `settings.json`, such as
`storageCleanup.logsAfterDays`. To find a path, change the setting in Weavewing and look in
`settings.json` under `~/.weave/userdata`.

- `"locked": false` sets a default. It applies wherever the user has not chosen a value of their
  own, and users can change it.
- `"locked": true` sets the value. Users and agents cannot change it, in Settings or in a project's
  settings, and Settings shows the control as managed by your organization. Removing the policy
  brings back the user's own value.

A few settings need care:

- A default cannot add an entry, such as a provider instance, because users could never remove it.
  Lock the entry instead, or set provider fields with [`providers.instances`](#providers).
- A setting that can be empty, such as `defaultModelSelection`, is managed as a whole. You cannot
  manage one field inside it.
- `defaultRuntimeMode` cannot be broader than [`maxRuntimeMode`](#permission-modes).
- `worktreeCleanup`, which projects can also set, overrides the `worktree` rules in
  `storageCleanup`. Lock it along with those rules; Weavewing refuses a policy that locks only the
  rules.
- `idleCompaction` and `compactIdleThreads` no longer trigger compaction. Claude Code's
  own context threshold still applies.
- `observability` cannot be managed. Its OTLP endpoints come from each user's environment
  variables, settings file and desktop startup input, which a policy cannot override.
- A provider instance's fields override each other, so lock `providerInstances.<id>` as a whole,
  or pin single fields with [`providers.instances`](#providers). Weavewing refuses a lock on one
  field inside an instance. A whole-instance lock covers only that instance; to cover every
  instance of a provider, use `providers.instances`.

## Limits

`limits` restricts what Weavewing may do. Leave a key out to keep Weavewing's normal behavior.

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop"],
    "tailscaleServe": false,
    "webhookTasks": false,
    "browserCookieImport": false,
    "telemetry": false,
    "providers": {
      "allowedDrivers": ["claudeAgent", "codex"],
      "instances": {
        "claudeAgent": {
          "locked": true,
          "environment": [{ "name": "CLAUDE_CODE_USE_BEDROCK", "value": "1" }]
        }
      }
    },
    "updates": { "mode": "auto", "feedUrl": "https://updates.example.com/weave/" }
  }
}
```

### Permission modes

`maxRuntimeMode` is the broadest [permission mode](./permission-modes.md) any thread may use:
`approval-required` (Supervised), `auto-accept-edits`, `auto`, or `full-access`. It covers threads
that users start, agents start, and scheduled tasks start. A thread already above the limit cannot
run another turn until someone lowers its mode; its queued messages send once that happens. New
threads start at the limit when the user's default is above it.

With `maxRuntimeMode` set, you own each provider's launch settings: binary path, launch arguments,
config home, and the environment variables set on each provider. They come from
[`providers.instances`](#providers) or Weavewing's defaults, and users cannot change them, because a
wrapper script, a launch flag, or a variable such as `NODE_OPTIONS` could otherwise turn off the
provider's approvals. Pin the variables your users need, such as a gateway URL, in
`providers.instances`.

Variables in the environment that starts Weavewing itself still reach providers, and a default
binary path such as `claude` is looked up on that environment's `PATH`. The desktop app builds that
environment from settings the user controls, such as their shell profile, so a user could put their
own `claude` earlier on their `PATH`. Pin an absolute `binaryPath` in `providers.instances` for each
provider you allow.

ACP agents' own mode menus have no effect under `maxRuntimeMode`, except Antigravity's, whose modes
Weavewing can place under the limit. Users still choose which ACP Registry agent runs; leave
`acpRegistry` out of `allowedDrivers` to stop that.

The limit decides which modes Weavewing asks the provider for. It is not a sandbox; see
[What a policy does not cover](#what-a-policy-does-not-cover).

### Clients and Tailscale Serve

`clients` lists how the server may run:

- `desktop`: as the desktop app's own server.
- `local-browser`: as a server only browsers on this machine reach, such as `weavewing serve`.
- `remote`: reachable from phones, other computers, and hosted web apps over the network.

`remote` is the line that matters. A server reachable from the network also accepts browsers on
this machine, and the two local kinds differ only in how Weavewing was started. On machines with the
desktop app, keep `desktop` in the list, or the app cannot start.

Without `remote`, the server listens only on a loopback address, creates no pairing links, and
signs out devices that paired earlier. It does not start with a host other than a loopback
address or `localhost`. A [background service](./background-service.md) installed before
`WEAVE_LAN` existed keeps private-network access, so without `remote` it refuses to start.
Run `weavewing up --no-lan` when its `service.env` sets no `WEAVE_HOST`, or set
`WEAVE_HOST=127.0.0.1` in `service.env`, then run `weavewing service restart`. The desktop app starts
with network access and Tailscale Serve off, whatever the user chose.

To allow LAN clients while refusing Tailscale Serve, include `remote` in `clients` and set
`"tailscaleServe": false`. Omitted or `true` leaves Serve available when `remote` is allowed.
The desktop app keeps its Tailscale HTTPS control off under this limit. On Windows, the matching
registry value is `TailscaleServe` (`REG_DWORD`, `0` to refuse, `1` to allow).
Deploy a build that supports this limit before adding the key: older builds reject unknown policy
keys and refuse to start.

`"tailcat"` controls [tailcat](./remote-access.md#tailcat), which reaches the server from any
network, farther than Serve. When it is omitted it follows `tailscaleServe`, so a policy that
refuses Serve refuses tailcat too; set `"tailcat": true` to allow it anyway, or `false` to refuse
it on its own. Without `remote` in `clients` tailcat is always refused. A refused tailcat stays
off, `weavewing connect` explains the refusal, and Settings shows it as managed. On Windows, the
matching registry value is `Tailcat` (`REG_DWORD`). The same deployment caution applies.

When Serve is refused, either by this limit or by leaving out `remote`, startup turns off each
Tailscale Serve route, HTTPS or TCP, that forwards to this server and leaves other routes alone.
It does not start while a detected route stays on, or while Tailscale's answer cannot be read;
the error names the command that turns the route off. A route whose target is a name, such as
`localhost` or another machine on the same port, also stops it, since a name can resolve to this
server; change the route or Weavewing's port.

For a wildcard bind, the check includes routes to loopback addresses on the server's port. A
loopback route on a specific LAN or `localhost` bind, or an IPv6 loopback route on an IPv4-only
bind, may belong to another service; startup refuses without deleting that route. Change the
route or Weavewing's port.

If Tailscale is installed but does not answer, startup refuses until Tailscale can be checked;
open Tailscale and finish setting it up, or remove it. This applies to both the initial check
and verification after removing a route. Startup continues when Tailscale is not installed,
not running, or logged out. Routes Tailscale kept can return when it runs again, so restart
Weavewing after that.

This limit does not disable Tailnet pairing (lock `tailnetConnect.enabled` to `false` for that),
or prevent a LAN listener from being reached through a tailnet interface. Those clients still
follow `clients` and pairing permissions.

### Other capabilities

- `webhookTasks: false`: scheduled tasks cannot use webhook triggers. Existing webhook tasks stay
  but do not run, and cannot be turned back on. Users can still edit or delete them.
- `browserCookieImport: false`: users cannot import cookies from another browser into Weavewing's
  browser.
- `telemetry: false`: the server and desktop app send no [product usage data](./telemetry.md).
  A policy cannot turn it on.

### Providers

`providers.allowedDrivers` lists the providers that may run, by ID: `codex` (Codex),
`claudeAgent` (Claude), `cursor` (Cursor), `grok` (Grok), `opencode` (OpenCode), `antigravity`
(Antigravity), `fx` (fx), `kiro` (Kiro), `pi` (Pi), `muse` (Muse Code), and `acpRegistry` (ACP
Registry).
`weavewing policy check` rejects an ID this version does not know. Threads on other providers stay,
marked unavailable, and users can still turn those providers off.

`providers.instances` sets fields on every instance of a provider, such as an environment variable
that routes Claude through Amazon Bedrock or a base URL for a company gateway. `binaryPath` and
`launchArgs` work only for providers that have those settings. With `"locked": true`, users cannot
change the fields you set. With `"locked": false`, the fields fill in only what the user left
empty. A `codex` entry that is locked, or any `codex` entry under `maxRuntimeMode`, also rules out
[Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), since that runtime would skip
your fields. In the same way, an `opencode` entry like that rules out a server URL, so OpenCode
starts the binary you set.

### Updates

Automatic checks also require **Check for updates automatically** in Settings → Privacy.
To lock that preference, use `"enableProviderUpdateChecks": { "value": false, "locked": true }`
in the policy's `settings` block. Manual checks remain available unless `mode` is `off`.

- `mode`: `auto` keeps the normal update flow. `off` stops Weavewing from checking for updates, for
  machines that get Weavewing through device management.
- `feedUrl`: Weavewing updates from your own mirror instead of GitHub: the desktop app, `weavewing update`,
  and updates started from another device. Publish only the versions you have approved, laid out
  as on a GitHub release. The release's update files (`latest.yml`, `latest-mac.yml`,
  `latest-linux.yml`, `latest-linux-arm64.yml`, and their `nightly` versions if you allow nightly)
  and the desktop installers they list go at the URL's root. The release's `weave-*` archives and
  `SHA256SUMS` go under `weavewing-v<version>/`. Also mirror the release's temporary `t3-*`
  archives while any machine still runs a version from before the Weave rename.
- `allowNightly: false`: the nightly channel is unavailable.

## What a policy does not cover

The policy controls what Weavewing does. Agents run through each provider's own CLI, which reads its
own configuration, such as `~/.claude`, and which a user can also run outside Weavewing. To restrict
those CLIs, use their own managed configuration, such as Claude Code's managed settings.

On a managed Windows machine, the desktop app does not run a WSL environment. A Weavewing server a
user starts inside WSL reads `/etc/weave/policy.json` in that distro, not the Windows policy.
Deploy the policy file there too if your users run Weavewing in WSL.

Without `remote`, Weavewing does not expose the server, but a user can still forward its local port
with other tools.

A user with administrator rights on the machine can edit or remove the policy. Weavewing enforces
the policy in its own processes, which run as the user, so it stops users from changing managed
settings in Weavewing but does not stop a user who modifies or replaces Weavewing itself. A version
from before managed policy ignores it too. To control which builds can run, use your device
management tool's application controls.

Locking `linkedEnvironmentsEnabled` to `false` pauses existing links and their reachability checks. You can still unlink an environment or revoke its access.
