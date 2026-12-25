import { randomUUID } from "node:crypto";
import { ShopError } from "./shop.js";

export function getOrder(shop, id) {
  const order = shop.db.prepare("SELECT * FROM orders WHERE id = ?").get(id);
  if (order === undefined) throw new ShopError(404, "unknown_order");
  const { refunded } = shop.db
    .prepare("SELECT coalesce(sum(amount_cents), 0) AS refunded FROM refunds WHERE order_id = ?")
    .get(id);
  return {
    id,
    status: order.status,
    email: order.email,
    // Orders from before cents were stored have only a dollar total.
    totalCents: order.total_cents ?? Math.round(order.total * 100),
    refundedCents: refunded,
    chargeId: order.charge_id,
    createdAt: order.created_at,
    items: shop.db
      .prepare(
        `SELECT sku, quantity, unit_price_cents AS unitPriceCents
         FROM order_items WHERE order_id = ? ORDER BY sku`,
      )
      .all(id),
  };
}

export async function refundOrder(shop, id, amountCents) {
  const order = getOrder(shop, id);
  if (!Number.isInteger(amountCents) || amountCents < 1) throw new ShopError(400, "bad_amount");
  if (order.refundedCents + amountCents > order.totalCents)
    throw new ShopError(409, "refund_too_large");
  const refundId = randomUUID();
  await shop.gateway.refund({ chargeId: order.chargeId, amountCents, key: refundId });
  shop.db
    .prepare("INSERT INTO refunds VALUES (?, ?, ?, ?)")
    .run(refundId, id, amountCents, shop.now().toISOString());
  return getOrder(shop, id);
}
