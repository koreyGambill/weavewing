# Invoices

Status: agreed, not built. Comes after the [order flow](order-flow.md).

- An order gets its invoice when it ships. With several shipments, each one gets an invoice for its goods.
- `GET /orders/:id/invoices` answers a list, oldest first: `number`, `kind` (`invoice` or `credit`), `date`, `totalCents`, `taxes`. An order from before this has none.
- Numbers look like `2026-0001`. They count up within a year (UTC) without a gap, whatever the order. The tax office checks this. Nothing that fails may use one up.
- Money paid back on an order with an invoice gets a `credit` for that amount, in the same series.
- A product has a tax rate in percent: `addProduct(shop, { ..., taxPercent })`, 19 when it is left out and for the products we have.
- Prices include tax. `taxes` has one entry per rate, lowest first: `{ percent, netCents, taxCents }`. `taxCents` is `gross * percent / (100 + percent)`, rounded, and `netCents` is the rest. All entries together add up to `totalCents` exactly, also when a discount is spread over goods with different rates.
