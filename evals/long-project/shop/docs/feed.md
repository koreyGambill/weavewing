# Feed for the bookkeeping

Status: agreed, not built. Comes with the [order flow](order-flow.md).

The bookkeeping program asks every few minutes what is new: `GET /feed?after=<next>&limit=100`.

- It answers `{ "events": [...], "next": "<cursor>" }`, oldest first. An event is `{ id, at, type, orderId, amountCents }`. Without `after` it starts at the beginning, and with nothing new `events` is empty and `next` stays the same. `limit` is at most 100, also when it is left out.
- Types: `order.reserved`, `order.paid`, `order.shipped`, `order.cancelled`, `order.expired`, `order.refunded`. `amountCents` is the order's total, or the money paid back.
- Everything that happened is in the feed exactly once, whichever way it happened: the shop's own calls, the tills' checkout, returns, the back office, the card processor's events. What was refused is not.
- `order.expired` carries the moment the reservation ran out, also when nobody looked until later.
- Orders from before this are not in the feed.
