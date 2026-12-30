# Scripts

The **Scripts** view in the side panel runs your own script files on the computer they are on,
without a model. The files stay where they are, and Weavewing reads them fresh for every run. The
view is in the web and desktop apps.

## Choose folders

Select **Folders…** and add the folders your scripts are in. Only files directly in a folder are
listed; add a subfolder separately. A file is listed when a comment at its top names it:

```sh
#!/bin/bash
# Weavewing: Open pull requests
# About: Lists what is open in the shop's repositories.
# Output: open-prs.html
# Time limit: 30 minutes
```

Only the first line is needed. `Output` names the file the result is in; without it, the result is
what the script prints. A script that names a file has to write it in every run. Without
`Time limit`, a run ends after 10 minutes. Files without such a comment are under **more files**,
where **Add** lists them too.

On macOS and Linux, a script runs through its `#!` line and need not be executable. On Windows,
`.ps1`, `.cmd`, `.bat`, `.js`, `.mjs` and `.py` files run, and `.sh` files with Git Bash.

## Run a script

**Run** starts it in its folder, with the environment of your login shell. Its output appears as it
comes. **Stop** ends the script and what it started. When a script ends, whatever it left in the
background ends too. A program that a script moves into a process group of its own, for example with
`setsid`, goes on running after **Stop**. On Windows, programs in the background can outlive the
script. A script runs once at a time. The view says when a file has changed since its last run.

## Run it at set times

In **Automations**, create an automation and choose **Runs a script**. It can keep one post in a
channel up to date with the result, as text or as an HTML page. The page's own scripts do not run
there. A link in it shows its real address and asks before it opens. Tick **Don't ask again** to
open links to exactly that site at once from then on, including any that the site forwards
elsewhere. **Settings** lists these sites under **Sites opened without asking**. Unusual addresses
always ask. After a run that failed or had no result, the post keeps its content and says when and
why the update failed. A script that keeps no post may print nothing. An empty list should therefore
print something like "No open pull requests". Two failed runs in a row raise an alert. The mobile
app shows the post but leaves these automations out of its list.

## Who can use it

Seeing the list needs the **filesystem read** permission, and output needs **terminal read**.
Choosing folders, running and stopping scripts, and setting up a script automation need the
**terminal** permission, because a script can do whatever you can. Agents cannot start, change or
read them; a list they ask for only says how many script automations it leaves out. Anyone who can
write to a chosen folder can change what runs.
