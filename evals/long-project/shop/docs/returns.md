# Returns

Status: agreed, not built. Comes after the [order flow](order-flow.md).

A customer brings goods back. Someone in the shop looks at them, and the money goes back to the card.

| Call                                                        | Answer                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /orders/:id/returns` `{ items: [{ sku, quantity }] }` | 201 and the return, `requested`: `id`, `orderId`, `status`, `items`, `refundCents`. 409 `not_shipped` for goods that have not been shipped. 409 `too_many` for more than was bought, counting earlier returns that were not rejected. 409 `too_late` more than 30 days after shipping. |
| `POST /returns/:id/receive` `{ resellable }`                | 200 and the return, `received`. The customer gets `refundCents` back. Goods that can be sold again go back on the shelf. Calling again answers the same and pays nothing. 409 `rejected` for a rejected return.                                                                        |
| `POST /returns/:id/reject`                                  | 200 and the return, `rejected`. 409 `already_received` after it was received.                                                                                                                                                                                                          |

The customer gets back what they paid, not the list price. With a discount on the order, every item carries its share of it. However the goods come back, in one go or one by one, the refunds of a whole order add up to exactly what was paid, to the cent. Together with refunds made by hand, an order never pays back more than was paid.
