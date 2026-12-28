# Antigravity

Weavewing runs Google's official Antigravity ACP agent on your selected environment.
By default it uses the same Google sign-in as the `agy` CLI in your terminal. Google controls
which models and account access are available through this agent.

## Set up Antigravity

On web or desktop, open **Settings > Providers**, choose the environment that runs
your project, and enable Antigravity. Install its runtime there. If you already signed in with
`agy` on that environment, Antigravity is ready; refresh provider status to load models.
Otherwise choose **Sign in**. Wait for Weavewing to confirm account access and load models
before starting a thread. Once the runtime is installed, you can also sign in from
**Settings > Providers** in the mobile app.

Installation continues if you leave settings or reconnect. Setup requires
permission to operate the environment; update an older server if it does not offer
Antigravity setup.

### Sign in

Choose **Sign in**, then **Open browser** or copy the link into a browser on any device. After
you approve, Google shows an authorization code. Paste it into the **Authorization code** field
in the client where you started sign-in, then choose **Continue**. The full address of that final
page also works. Only that Weavewing sign-in session can finish the attempt; if it expires, start
sign-in again and use the new link.

The code is a temporary credential. Paste it only into the setup field. Weavewing confirms account
access and loads models after Google accepts the code.

Signing in stores the account where the instance keeps it. A Google-account instance without a
private profile path shares `~/.gemini` with the `agy` CLI: sign-in stores the CLI's credential
there and sessions keep their conversations there, but Weavewing never changes the CLI's settings
or folder permissions. Weavewing removes only the temporary sessions it creates to check access.

### Other sign-in methods

Only a Google account can share the `agy` CLI's sign-in. Every other method keeps this instance's
own profile, so an API key or GCP project is never combined with whichever account `~/.gemini`
holds. Without a **Private profile path**, that profile is the instance's own folder in the
server's state folder. Choose **Sign-in method**:

| Method                     | Credentials                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| Google account             | Personal Google sign-in with a pasted code                                                   |
| Gemini Enterprise          | Google sign-in with a pasted code, GCP project, and GCP location                             |
| Gemini API key             | API key; choose Connect without a browser                                                    |
| Agent Platform / Vertex AI | API key, or GCP project and location with Application Default Credentials on the environment |

The environment stores the Antigravity API key outside its settings file, and
clients only see whether one is saved. The agent uses the method and credentials selected for this instance;
ambient `GEMINI_API_KEY` and Google credential variables do not override them.
Changing the method stops the instance's sessions. Sign out before replacing an
account.

## Runtime installation

Managed installation supports Apple Silicon and Intel macOS, Linux x64 or ARM64
with glibc or musl, and Windows x64 or ARM64. Allow at least 1.25 GiB of free disk
space for downloading and staging an update.

### Use a manual installation

Install [Antigravity CLI](https://antigravity.google/docs/getting-started) on the environment.
Set **Binary path** to its `agy` executable and update it yourself.
Leave the field blank to use the managed runtime, or a compatible executable on
`PATH` if no managed runtime is installed.

## Update the managed runtime

In web or desktop provider settings, choose **Update Antigravity** when an update
is available. Weave checks Google's CLI release channel while provider update checks
are enabled. Installing or reinstalling also checks that channel. Updates keep
your profile and existing runtime available if the new release fails validation.

If setup reports that the managed Antigravity executable is incomplete, retry
installation in provider settings. Weave verifies a fresh download before
replacing the executable and keeps your profile. Let any sessions using that
release finish before retrying.

Updating an older 1.4.5 installation migrates it to the native CLI. You may need to
sign in again after migration. Threads already running finish with their original
runtime; new sessions use the updated release. Custom binary paths keep using the
executable you selected.

## Models and threads

The model list comes from your Antigravity account, including Claude and GPT models
when your plan has them. Pick a thinking level beside the model list in the model picker; it
shows only the levels the selected model supports. A resumed thread keeps its
selected model. If access to that model ends, select another available model
before continuing.

Antigravity creates empty `.gemini/skills` and `.agents/skills` folders in the
workspace when a session starts. Git does not track empty folders, so they never
appear in commits.

Use Antigravity's native `/plan` command for planning. Tool approvals follow [Permission modes](./permission-modes.md).
Questions with fixed choices still need one of the offered answers, even in
**Full access**.

Weavewing keeps conversation history and file diffs, but Antigravity cannot rewind
its conversation. Reverting a thread or editing and resubmitting an earlier turn
is unavailable. Continue with a follow-up message or start a new thread.

Manual context compaction is unavailable through Antigravity's ACP runtime, even
though its CLI has `/compact`. Send `/clear` when you need a fresh context.

### Skills and attachments

Put project skills in `.agents/skills`. Weavewing also reads `.gemini/skills` and the
legacy `.agent/skills` directory. Among these project locations, the first copy
wins in this order: `.gemini/skills`, `.agents/skills`, `.agent/skills`. See
[commands and skills](./composer.md#commands-and-skills) for invoking them.

Skills for every project go in `~/.gemini/config/skills` or
`~/.gemini/antigravity-cli/skills`. Antigravity does not read `~/.agents/skills`,
so a skill there only appears when the project itself is your home directory.

Antigravity receives images and audio directly, and reads PDFs and text files as
documents. With the managed runtime on macOS and Linux, an MP4 video up to 20 MiB
is sent as video to Gemini models. Other attachments, and videos for other models, are passed as a
saved file path for the agent to inspect with its tools.

### Subagents

Antigravity groups subagent activity into batches. Open a batch and select
**Subagent work** (**Work** on mobile) to read each child's role, prompt, and recent steps. This view
is read only: you cannot message or control individual subagents, and an idle
batch does not confirm that every child succeeded. If Antigravity did not record
which children a batch started, the view says so. See
[agent work](./thread-sidebar.md#inspect-agent-work) for where to inspect
activity.

## Accounts and removal

A Google-account instance without a private profile path shares the `agy` CLI's account, so every
such instance uses the same Google sign-in, and only one of them can sign in at a time. To use
another account, add an Antigravity provider instance in **Settings > Providers** on web or
desktop and give it a **Private profile path**; each private profile has its own sign-in.
Downloaded runtimes are shared on the environment.

| Action                    | Effect                                                                      |
| ------------------------- | --------------------------------------------------------------------------- |
| Disable                   | Stops the instance's sessions and keeps its Google sign-in.                 |
| Sign out                  | Private profiles only: stops the instance's sessions and removes its login. |
| Remove downloaded runtime | Removes the shared installation and keeps Google credentials.               |

All three keep thread history and workspace files. Sending `/logout` by itself in
a thread signs out a private-profile instance, including stopping that instance's other
sessions. Sign out, then sign in again to replace an account. To sign out of a shared
instance, sign out with the `agy` CLI.

Before removing a managed runtime, disable its instances and cancel any active
installation. Clear any explicit binary path pointing into that runtime. Removal
is refused while the runtime is in use.

### Threads from before the shared sign-in

Before Weavewing shared the CLI sign-in, every instance kept its own profile in the server's
state folder, under `providers/antigravity/`, in a folder named by a hash of the instance ID.
Weavewing does not delete it, and still reads subagent work and turn results from it. Instances
that use an API key, Agent Platform or Gemini Enterprise keep using that folder.

A Google-account instance now uses `~/.gemini`, which does not hold its earlier native sessions.
When an older thread continues, Antigravity cannot resume its native session, so Weavewing starts a
new one and gives it the thread's history. The agent's own memory of that session, such as its
plans and tool state, does not carry over. To resume older threads natively and keep that profile's
Google account, set the instance's **Private profile path** to its folder under
`providers/antigravity/` before you continue any older thread. A thread that already continued in
a new session stays in it.

## Run a native goal

When your Antigravity runtime offers `/goal`, send `/goal` followed by a verifiable
objective. Antigravity keeps working until it completes the goal or you cancel it.
If you still use the older 1.4.5 runtime, update Antigravity in provider settings,
then refresh provider status.

Use Stop to interrupt a running goal, then ask Antigravity to stop pursuing it
before starting more work. Ordinary follow-ups wait until the running turn ends.
Weave does not support Antigravity goal status, pause, resume, or clear commands.

## Check access and troubleshoot

Open **Usage > Limits** to see the remaining Gemini and shared Claude/GPT allowances
for Google sign-ins. Each group has separate five-hour and weekly limits and reset
times. Limits refresh with provider status and include usage outside Weavewing.

A server restart keeps your Google sign-in. The provider shows the saved account
until a session, a refresh, or a sign-out reports something new.

To check access and reload models, use **Refresh provider status** in web or desktop
provider settings, or **Refresh models** in mobile thread settings. If asked to
sign in again, use provider settings on web or desktop, or **Settings > Providers** on mobile.

If Google reports `SUBSCRIPTION_REQUIRED`, an account restriction, or a usage limit,
follow the provider's message and any retry time. See [Google's account plans][plans]
for eligibility.

[plans]: https://antigravity.google/docs/plans
