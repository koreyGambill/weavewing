# How channel messages become read

Losing an unread message is the worst fault a channel can have, and each way to mark one is in a
different place. So every way has a line here and a test. **Add a line before you add a way.**

The server stores one position per channel and one per post for its answers. Both only move forward.
A dot, a count and the **New** line follow the server alone, so all devices agree.

| What makes it read                             | Who                   | What is checked                                                                                                                                                                      | Test                                                    |
| ---------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| A message on screen                            | web, desktop          | It shows whole, or its end if it is taller than the page. It shows for 1.5 seconds without a break, with nothing lying over it, in the window in use. Growing starts the time again. | `useSeenOnScreen.browser.test.tsx`                      |
| Several of them                                | web, desktop          | The position moves to the last one before any that was not seen, is snoozed or is not loaded.                                                                                        | `reading.browser.test.tsx`: in order, snoozed, far away |
| An answer on screen                            | web, desktop          | Per post, up to the first answer that was not seen, in whatever order they were. It says nothing about the post.                                                                     | same file: answers                                      |
| One message opened from a notification or link | web, desktop          | It was seen itself, and it is the next one after the position.                                                                                                                       | same file: single message                               |
| **Mark as read up to here**                    | web, desktop          | A click, on a post or an answer. Alerts do not have it.                                                                                                                              | same file: by hand                                      |
| **Mark all as read**                           | web, desktop          | A click. A channel up to its newest post and answer. Alerts as far as they are loaded without a gap.                                                                                 | same file: whole channel                                |
| **Mark read** in Catch up                      | web, desktop          | The user's choice, saved on closing. It covers what the card knew.                                                                                                                   | `ChannelsView.browser.test.tsx`: catches up             |
| Posts on screen                                | phone                 | Every unread post above was on screen too.                                                                                                                                           | `feedScrollback.test.ts`                                |
| Answers on screen                              | phone                 | Up to the first one that was not seen.                                                                                                                                               | `useAnswersSeen.test.ts`, `feedPostState.test.ts`       |
| **Mark all read**                              | phone                 | A tap. Alerts end before one that is snoozed or not loaded.                                                                                                                          | `feedScrollback.test.ts`                                |
| `channel.mark-read`                            | server, for every app | The post exists. Never backwards, and never past a snoozed alert, which is checked in the statement that stores it.                                                                  | `NotificationService.test.ts`: never reads past         |
| `channel.mark-answers-read`                    | server, for every app | Never backwards, and only answers that exist.                                                                                                                                        | `NotificationService.test.ts`                           |
| Mark all read in the older inbox               | phone, older apps     | Alerts only, never past a snoozed one.                                                                                                                                               | `NotificationService.test.ts`: never reads past         |

What never makes a message read: acknowledging, dismissing or snoozing it, an agent reading the
channel, muting the channel, opening Catch up, and loading or drawing the message. With **Mark as
read** set to by hand, nothing on screen does. A user who may only read marks nothing. The user's own
messages are never new, and a post that is renewed in place does not become unread again.

Alerts have a second state beside this: whether they still wait for the user (`read_at`, despite its
name). Acknowledging ends that, also from the older inbox, where it is called reading. It decides the
count of Alerts and never moves the position, and reading an alert never ends its waiting.
