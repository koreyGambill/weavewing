# Back office

Status: agreed, not built. Comes after the [order flow](order-flow.md).

Plain pages for the people in the shop, without scripts, in the style of the product page.

- `GET /office/orders` lists orders, newest first, 20 to a page: a link to the order, its email, status and total as `$12.50`. `?status=paid` shows only those. When there are more, a link with `rel="next"` leads on and keeps the filter.
- `GET /office/orders/:id` shows one order with its goods, total, refunds and tracking number.
- The page has a form for what can be done now, and no form for what cannot: `POST /office/orders/:id/ship` with a field `tracking`, and `POST /office/orders/:id/cancel`. Both send the browser back to the order with 303. When it is refused, the page says so with the status of the refusal.
- What customers typed is shown as text, never run as part of the page.
