# How channel messages become read

Losing an unread message is the worst fault a channel can have, and each way to mark one is in a
different place. So every way has a line here and a test. **Add a line before you add a way.**

The server stores one position per channel and one per post for its answers. Both only move forward.
Where a single post differs, `notifications.seen` says so: 1 for read ahead of the position, a negative
number for marked as unread by the user. Each mark has a number of its own. Once nothing unread is left
before them, the position moves over the ones read ahead. Apps that know only the position are
therefore never told that an unread post is read. A dot, a count and the **New** line follow the server
alone, so all devices agree.

**Nothing automatic clears a mark that the user made by hand**, except seeing that very mark on a later
visit. An app that reads past it leaves it, whatever its age.

`Channel.seenPosts` tells an app that its server takes single posts. "Older server" below is one
without it. There the page moves the position alone and offers no **Mark as unread**.

| What makes it read                             | Who                   | What is checked                                                                                                                                                                                                                                                          | Test                                                                                         |
| ---------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| A message on screen                            | web, desktop          | It shows whole, or its end if it is taller than the page. It shows for 1.5 seconds without a break, with nothing lying over it, in the window in use. Growing starts the time again.                                                                                     | `useSeenOnScreen.browser.test.tsx`                                                           |
| Any of them                                    | web, desktop          | Each on its own, whatever lies before it. A snoozed one is not looked at, and seeing it asleep does not count once it wakes.                                                                                                                                             | `reading.browser.test.tsx`: whatever lies before, around a snoozed one                       |
| One marked as unread                           | web, desktop          | Only on a later visit: the page was closed or its window out of sight for more than 10 seconds since. A reload does not end a visit. The page names the mark it saw. One made during the visit, on any device and also on a post that is not loaded, waits for the next. | same file: until a later visit, begins a new visit, from another device, marked once more    |
| Several, older server                          | web, desktop          | The position moves to the last one before any that was not seen, is snoozed or is not loaded.                                                                                                                                                                            | `reading.browser.test.tsx`: in order, snoozed, far away                                      |
| An answer on screen                            | web, desktop          | Per post, up to the first answer that was not seen, in whatever order they were. It says nothing about the post.                                                                                                                                                         | same file: answers                                                                           |
| One message opened from a notification or link | web, desktop          | It was seen itself. On an older server it must also be the next one after the position.                                                                                                                                                                                  | same file: single message                                                                    |
| **Mark as read**, **Mark as unread**           | web, desktop          | A click on that post, also on an alert. A snoozed alert has neither.                                                                                                                                                                                                     | same file: one message by hand                                                               |
| **Mark as read up to here**                    | web, desktop          | A click on an answer, or on a post of an older server, where alerts do not have it.                                                                                                                                                                                      | same file: by hand                                                                           |
| **Mark all as read**                           | web, desktop          | A click, sent with `everything`. A channel up to its newest post and answer in one step, also what was marked as unread. Snoozed alerts stay new. On an older server Alerts go only as far as they are loaded without a gap.                                             | same file: whole channel, in one step                                                        |
| **Mark read** in Catch up                      | web, desktop          | The user's choice, sent with `everything` on closing. It covers what the card knew. Alerts that slept when the user decided stay new, also if they woke since.                                                                                                           | `ChannelsView.browser.test.tsx`: catches up; `reading.browser.test.tsx`: from Catch up       |
| Posts on screen                                | phone                 | Every unread post above was on screen too. The phone does not show marks as unread yet, and does not clear them.                                                                                                                                                         | `feedScrollback.test.ts`; `NotificationService.test.ts`: keeps what was marked unread        |
| Answers on screen                              | phone                 | Up to the first one that was not seen.                                                                                                                                                                                                                                   | `useAnswersSeen.test.ts`, `feedPostState.test.ts`                                            |
| **Mark all read**                              | phone                 | A tap, sent with `everything`. Apps from before that leave what was marked as unread. Alerts end before one that is snoozed or not loaded.                                                                                                                               | `feedScrollback.test.ts`                                                                     |
| `channel.mark-post`                            | server                | The user's own word on one post, so the later one wins. A snoozed alert stays unread.                                                                                                                                                                                    | `NotificationService.test.ts`: that very mark                                                |
| `channel.mark-seen`                            | server                | Only the named posts, never a snoozed alert. One marked as unread only with the number of its present mark.                                                                                                                                                              | `NotificationService.test.ts`: single posts, that very mark                                  |
| `channel.mark-read`                            | server, for every app | The post exists. Everything up to it, except alerts that sleep now or slept when the user decided, which is checked in the statement that stores it. Marks as unread stay without `everything`. The position never goes backwards.                                       | `NotificationService.test.ts`: never reads past, keeps what was marked unread, sleeping ones |
| `channel.mark-answers-read`                    | server, for every app | Never backwards, and only answers that exist.                                                                                                                                                                                                                            | `NotificationService.test.ts`                                                                |
| Mark all read in the older inbox               | phone, older apps     | Alerts only, never past a snoozed one, and never what was marked as unread: these apps do not know such marks.                                                                                                                                                           | `NotificationService.test.ts`: never reads past                                              |

What never makes a message read: acknowledging, dismissing or snoozing it, an agent reading the
channel, muting the channel, opening Catch up, and loading or drawing the message. With **Mark as
read** set to by hand, nothing on screen does. A user who may only read marks nothing. The user's own
messages are never new, and a post that is renewed in place does not become unread again. Neither does
saving a message or taking it as a to-do read it.

Alerts have a second state beside this: whether they still wait for the user (`read_at`, despite its
name). Acknowledging ends that, also from the older inbox, where it is called reading. It never moves
the position, and reading an alert never ends its waiting. So there are two counts: what waits is the
badge of Alerts, and `newPostCount`, what is to be read, decides about dots, Catch up and **Mark all as
read**.

What the user has read, saved or taken as a to-do shows only in the app. Agents do not see it, and
neither does the command line, where a program cannot be told from a person. The same goes for the alert of a
reminder on a channel's message. The alert of a reminder on a thread's message stays visible to them on
purpose: it says only "Reminder: saved message", and an agent that sums up Alerts should be able to
mention it.
