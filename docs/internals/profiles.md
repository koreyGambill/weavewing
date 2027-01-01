# Profiles

A profile, such as Work or Personal, holds threads, arcs, folders and automations. The user sees all of them; an agent reaches only its own. This page holds the rule that keeps it so. The code is in [`apps/server/src/profiles`](../../apps/server/src/profiles).

## The check that counts is made in the transaction that writes

A thread can move to another profile at any moment. A check made earlier, when a tool starts or a text is put together, protects nothing by itself: the move can come right after it. So there is one number, in `profile_moves`, that goes up in the transaction of every change of a home. Work reads the number first, then the homes and the words, and the transaction that writes compares it. If anything has moved, nothing is written and the work starts again from the beginning. The code is in `moves.ts`.

- **An agent's command** needs nothing: `dispatch` reads the number, checks every thread the command names (`reachedThreadIds`), plans and commits. It plans again up to twice. A repeated command compares the number before it gets its stored receipt.
- **A text the server words itself** names whose words it holds in `wordsOf`, or it does not compile (`wordsOf.ts`). Name the one thread it quotes, or the profile. If it holds the words of several threads, or names goals, build it inside `whileUnmoved`, from the first read to the dispatch, pass on the count that gives you, and leave out what is in another profile. A new writer also needs an entry in `wordsOf.test.ts`. If a cast gets a message past the type, it is refused once there is a second profile, and logged as an error.
- **A tool that hands out what it reads** is declared with `reads`, `readsHistory` or, for an answer that holds other threads' rules, `readsAsCallerOfOthers`. It then reads again when something moved before it answers. If it has stored something, it keeps its answer, because that write compared the number. A tool that waits calls `fromHere` after its wait.
- **The prompt of a turn** is compared when the run is set to running, and again right before it goes to the provider, because sizing it and reading documents take time. The first time the start begins again, the second time the prompt alone is made again. A turn that runs is never touched.
- **A helper's report** is compared by both homes in the transaction that writes it to the parent. If they differ, the parent learns only that the helper has ended.
- **A linked computer's answer** is given only to a caller that is still in the first profile when it arrives.
- **A transaction that reads homes and writes** needs no number, because no move can come in between.

What stores a home, and what counts a change of it (`moves.test.ts` fails for a new column until it is added there):

| Home of                                          | Stored in                            | Can change by                                               | Counted by                             |
| ------------------------------------------------ | ------------------------------------ | ----------------------------------------------------------- | -------------------------------------- |
| Thread                                           | `payload_json` of its projection row | the user moving it                                          | trigger `profile_moves_thread`         |
| Arc or folder, with all goals in it              | `payload_json` of its projection row | the user moving it, or a group going into another container | `recordGroupChange`, its one writer    |
| Automation                                       | `scheduled_tasks.home_profile_id`    | being bound to another thread                               | trigger `profile_moves_task`           |
| The first profile, for everything without a home | `profiles.is_first`                  | naming another one the first                                | trigger `profile_moves_first`          |
| Everything of a deleted profile                  | `profiles`                           | deleting it                                                 | trigger `profile_moves_deleted`        |
| Channel, which can belong to several             | `channel_profiles`                   | the user changing whom it belongs to                        | `channel.set-profiles`, its one writer |
| Author of a post or answer                       | `author_profile_id`                  | nothing, it is the profile of that day                      | nothing                                |

A decision, an instruction or an override has the home of the thread it was made in.

The number only says that something moved. What may be seen is still decided by the filters by home, so a text that names threads or goals needs them where it is made. A stored text can name somebody who moves later: store ids beside names, and take the names out when the text goes out (`withoutNamesElsewhere`).

A text for a new turn is filtered by the home of the thread that receives it, never by whoever triggered the turn.

Only the user can move anything, so an agent cannot make others start again. While there is one profile the number never changes.

## Whose work it is

Every piece of work says whom it is for. A tool call carries its thread. A request of the user's app counts as the user's, for every route at once (`server.ts`). Work that goes on after them, or starts by itself, states it with `actingFor`:

- `{ threadId }` or `{ homeProfileId }`, when it is for one thread or profile. Where no profile was stored, set the first one.
- `theUser`, when the user asked for it.
- `theServer("reason")`, when the server must see every profile and nothing it reads reaches an agent as it is. `callers.test.ts` lists every such place, so a new one has to be added there.

`callerHome` answers from that. `forkParked` marks background work that stated nobody. While there is one profile, a read by such work is logged once per place and goes on. With a second one it fails, and in tests it always does.

Threads, arcs and automations without a home belong to the first profile, so nothing had to be rewritten when profiles arrived.

## Channels

A channel belongs to one profile, several or all (`channel_profiles`, `channels.ts`). No row means the first profile. `NotificationService` asks `belongsTo` for every list, read, post and answer, for the notes a new turn gets, and for automations on posts. A channel out of reach is "not found"; posting under its name says the name isn't available. The user sees every channel, and what is published to clients is always read for the user, whoever's work caused it.

One thread per profile can listen to a channel. Each has its own row in `channel_listeners`, with its own count towards the pause and its own waiting messages, so a busy or paused one holds up nobody. `wakeRefusal` decides alone what may wake it:

- An agent of another profile wakes it even when the thread may do more than that agent, because the user shared the channel. The channel's switch (`listener_wakes`) turns this off. Within a profile the rule on permissions stays, and a limited automation wakes nobody.
- Messages from outside need the user's permission, which only a thread of the first profile can get.
- An ordinary automation on posts hears agents of its own profile only.

The post reaches the thread as text, from `other-profile:<thread> · <profile>`, without the author's id or link. When a profile loses the channel, its listening automation is switched off and says why. It stays off, also if the channel comes back, until the user switches it on.

A post keeps the profile its author was in when it was written. An agent of another profile reads it as text, under the name of the thread and its profile, without ids or links (`asReadBy`). An automation hears an agent's post only in the profile it was written in. Every agent may raise an alert and reads those of its own profile.

## What stays open on purpose

Lists that say who else uses a checkout (`getShellSnapshot`, `readShellSnapshot`) are not limited, because the server must see every user of a folder before it removes one. No agent tool returns them. A profile is not a lock: an agent that may run commands can read any file on the computer, and can use the command line to give itself a sign-in with the rights of a paired device, which reaches every profile.

## Settings

`settingHomes.ts` in contracts says for every setting whether it belongs to the computer, the device or a profile; a new setting does not compile without that. The first profile keeps its own in `settings.json`, where they always were, together with the computer's. Every other profile has a file of its own. A setting missing there has Weavewing's default, never the first profile's value.

`ServerSettingsService.getSettings` returns only what all profiles share, so reading a profile's setting from it does not compile. Say whose you need:

- `settingsOfThread(threadId)` for work on a thread, and `settingsByThread` for many at once.
- `settingsOfHome({ homeProfileId })` before there is a thread. A home without a profile means the first one.
- `settingsOfCaller` for a request. The app names the profile open in the window with every request, in `OPEN_PROFILE_HEADER`. Naming a profile that is gone is an error, never the first one instead.

A thread's home and its settings always come from the same answer. Take both from the caller or both from the thread, so nothing runs in one profile with what another one allows.

A file nobody can read must never give agents more than the user chose. While the server runs, the last settings it could read go on. After a start, `strictSettings` apply: agents ask first and reach no browser, devices or folders outside the projects, also in threads that automations start. With several profiles, an account is then refused, because the file says which ones are offered. `settingsProblems` tells the app which file it is. A profile whose own file is damaged is shown strict settings, never another profile's.

The app gets the settings of every profile and shows those of the one open in its window (`configValueAtom`). "Copy all settings" leaves out which files outside the projects the user may edit, because that opens access.

App settings live on each device. The first profile keeps them in the one file that was always there, together with the device's; a further profile has an entry of its own (`ownClientSettings.ts`), and `useSettings.ts` joins the two. The server only says how a profile was created (`appSettingsStart`). A device copies the first profile's settings, theme included, when it first sees one made with "copy".

Work that belongs to a profile has to say so. Launching a thread and every method of `TextGeneration` require `homeProfileId`, so a caller that forgets it doesn't compile. `undefined` there means the first profile. The app fixes the profile when the user acts (`askedIn.ts`), so a request that waits for a connection still belongs to the profile it was started in. A request outside the socket that carries private words, such as a dictation, names its profile itself and is refused when it doesn't and there are several.

What else a profile keeps apart on a device, such as its theme, filters and stashed prompts, is stored under the name `profileKeyOf` gives. The name comes from the profile's id, never from its place in the list. Two windows can change the same entry, so `ownClientSettings.ts` reads, changes and writes it under one browser lock. `index.html` picks the theme the same way before the app loads, so both have to change together. Browser history is kept by project and the home of the thread, not by the open profile, because a page can load while another profile is open.

### Sign-ins

A sign-in stays on the computer, and each profile lists those it doesn't offer (`withheldProviderInstances`). `resolveProjectProviderInstanceEnabled` asks that list first, so a project both profiles share can't switch one on again. It needs the settings of the thread's profile, and passing the computer's doesn't compile. Whatever chose the model, `ProviderSessionManager.open` refuses before every turn, also when the profile's settings can't be read.

`signInRefusal` is the one question "may this profile use this account". Everything that picks an account for background work asks it: titles, summaries, commit texts, reviews, comment answers and goal checks. When the account chosen in the settings isn't offered, the work doesn't happen. Comment answers and goal checks choose an account themselves, and only among the offered ones.

The user picks the accounts while creating a profile. The list is stored in the same step as the profile, so it never exists with more accounts than were picked, and a failure leaves no profile.

A new sign-in is offered only in the profile it is added in: `offerOnlyToCaller` first puts it on the list of every other profile, so nothing shows it if adding fails halfway. This is no lock. An agent that may run commands can still read a sign-in's files.

The built-in browser's own sign-ins, to websites, are shared by all profiles, and so is the default browser profile. An agent's tab takes the default that a window reported last, whichever profile that window showed.
