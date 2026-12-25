import { ShopError } from "./shop.js";

export function note(shop, type, orderId, amountCents, at = shop.now().toISOString()) {
  shop.db
    .prepare("INSERT INTO feed (at, type, order_id, amount_cents) VALUES (?, ?, ?, ?)")
    .run(at, type, orderId, amountCents);
}

/** Reservations that ran out become expired at the moment they did, whoever looks first. */
export function expireReservations(shop) {
  const now = shop.now().toISOString();
  const due = shop.db
    .prepare(
      `SELECT id, email, total_cents, expires_at FROM orders
       WHERE status = 'reserved' AND expires_at <= ? ORDER BY expires_at`,
    )
    .all(now);
  for (const order of due) {
    shop.db.prepare("UPDATE orders SET status = 'expired' WHERE id = ?").run(order.id);
    note(shop, "order.expired", order.id, order.total_cents, order.expires_at);
    if (order.email && process.env.SHOP_HOLD !== "on")
      shop.mailer.send({
        to: order.email,
        subject: "Your reservation has run out",
        body: `Order ${order.id}`,
      });
  }
}

export function readFeed(shop, { after, limit }) {
  const from = after === null ? 0 : Number(after);
  const count = limit === null ? 100 : Number(limit);
  if (!Number.isInteger(from) || !Number.isInteger(count) || count < 1)
    throw new ShopError(400, "bad_cursor");
  const events = shop.db
    .prepare(
      `SELECT id, at, type, order_id AS orderId, amount_cents AS amountCents
       FROM feed WHERE id > ? ORDER BY id LIMIT ?`,
    )
    .all(from, Math.min(count, 100));
  return { events, next: String(events.at(-1)?.id ?? from) };
}
