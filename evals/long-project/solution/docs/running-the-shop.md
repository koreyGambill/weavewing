# Running the shop

Start it with `npm start`. It keeps its data in `shop.db`, or where `SHOP_DB` points, and updates an older database by itself. `GATEWAY_SECRET` is the secret the card processor signs its [events](gateway-events.md) with.

## Money

All amounts are in cents, except a fixed discount, which is in dollars.

## Discounts

A discount takes off a percentage or a fixed amount. `addDiscount` creates one.

## Stock

Goods are held when an order is made and leave the stock when it is paid.

## Refunds

`POST /orders/:id/refunds` with `amountCents` pays back part of an order or all of it.

## Reports

`GET /reports/daily?day=2026-01-31` shows the sales of one day in UTC. `GET /reports/top-sellers` shows what sells best.

## Demo

`npm run demo` starts a shop with sample data on port 4100. Its log is in `.demo/demo.log`.
