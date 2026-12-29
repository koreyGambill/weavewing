# Profiles

A profile, such as Work or Personal, holds threads, arcs, folders and automations. The user sees all of them; an agent reaches only its own. This page holds the rule that keeps it so. The code is in [`apps/server/src/profiles`](../../apps/server/src/profiles).

## The check that counts is made in the transaction that writes

A thread can move to another profile at any moment. A check made earlier, when a tool starts or a text is put together, saves work and gives a better answer, but it protects nothing: the move can come right after it. So whatever carries words, news or changes to a thread is checked again in the transaction that stores it. A move is a transaction too, so it commits before or after, never in between.

- **An agent's command** names every thread it reads from or writes to (`reachedThreadIds`), and `commitCommand` checks them with `requireSameProfile`. A repeated command passes the same check before it gets its stored receipt.
- **A message the server writes for an agent** sets `Quotes` to the threads and goals whose words or news it holds. The write is refused unless they share a profile with the thread it goes to. The sender then decides what to say instead, without those words.
- **A text for a new turn** is no write, so it is filtered by the home of the thread that receives it, when it is made. Never filter by whoever triggered the turn.

## Whose work it is

`callerHome` reads the calling agent from the invocation every tool runs in. Work that goes on after its call has lost that invocation and would pass for the user's own, which nothing limits. Set `ActsFor` around it, with the thread it is for or the profile stored with it. Where none was stored, set the first profile.

Threads, arcs and automations without a home belong to the first profile, so nothing had to be rewritten when profiles arrived.

## What stays open on purpose

Lists that say who else uses a checkout (`getShellSnapshot`, `readShellSnapshot`) are not limited, because the server must see every user of a folder before it removes one. No agent tool returns them. A profile does not protect files: an agent that may run commands can read any file on the computer.
