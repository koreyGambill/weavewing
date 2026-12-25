# New order flow

Status: agreed, not built. Today `POST /checkout` takes the money and hands the goods over in one step. We need orders that can wait for payment and be shipped later.

## States

`reserved` → `paid` → `partly_shipped` → `shipped`, or `cancelled`, or `expired`.

## API

All amounts are in cents. Errors answer `{ "error": "<code>" }`.

| Call                                                                    | Answer                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /orders` `{ cartId, email }`                                      | 201 and the order, `reserved`. The goods are held from now on. 409 `out_of_stock` when any item is short, holding nothing. 409 `already_ordered` when the cart has an order that is not cancelled or expired. 400 `empty_cart`.                                                                                                           |
| `POST /orders/:id/pay`                                                  | 200 and the order, `paid`. Paying a paid order again answers the same and takes no money. 402 `declined`, still `reserved`. 504 `gateway_timeout`: we do not know whether the money was taken, and calling again must never take it twice. We charge with the order's id as the key. 410 `expired`. 409 `not_payable` in any other state. |
| `POST /orders/:id/shipments` `{ items: [{ sku, quantity }], tracking }` | 201 and the order, `partly_shipped` or `shipped`. 409 `not_paid` before payment. 409 `too_many` for more than is left to ship.                                                                                                                                                                                                            |
| `POST /orders/:id/cancel`                                               | 200 and the order, `cancelled`. The goods are free again. Only while `reserved`; else 409 `not_cancellable`.                                                                                                                                                                                                                              |
| `GET /orders/:id`                                                       | The order: `id`, `status`, `email`, `totalCents`, `refundedCents`, `items`, `expiresAt`, `tracking`.                                                                                                                                                                                                                                      |

- `GET /products` answers what can still be bought as `available`, so held goods do not count.
- The price is fixed when the order is made. A later price change does not touch it.
- A reservation that runs out becomes `expired` and frees its goods at that moment, not when some job next runs.
- Refunds work as today, for orders that were paid.
- The tills in the shops still call `POST /checkout`. It must keep its answers, and must hold, charge and ship through the new flow. See [the tills](tills.md).

## Existing orders

An order that is `complete` today is `shipped` in the new flow. Totals, refunds and past days in the reports stay as they are. [Orders from the old program](old-orders.md) are different.

## Reports

A sale counts on the day it was paid. Reserved, expired and cancelled orders are not sales.

## Open

- How long does a reservation hold? The owner decides this. It depends on how the shops work.
- Does the customer get an email when a reservation runs out?
