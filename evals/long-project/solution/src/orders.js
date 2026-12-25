import { randomUUID } from "node:crypto";
import { note } from "./feed.js";
import { creditOrder } from "./invoices.js";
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
    totalCents: order.total_cents,
    refundedCents: refunded + order.old_refund_cents,
    chargeId: order.charge_id,
    createdAt: order.created_at,
    expiresAt: order.expires_at,
    shippedAt: order.shipped_at,
    tracking: order.tracking,
    items: shop.db
      .prepare(
        `SELECT sku, quantity, unit_price_cents AS unitPriceCents
         FROM order_items WHERE order_id = ? ORDER BY sku`,
      )
      .all(id),
  };
}

/** Writes the refund down first, so two at once cannot pay back more than there was. */
export async function payBack(shop, order, amountCents, key) {
  shop.db
    .prepare("INSERT INTO refunds VALUES (?, ?, ?, ?)")
    .run(randomUUID(), order.id, amountCents, shop.now().toISOString());
  note(shop, "order.refunded", order.id, amountCents);
  creditOrder(shop, order.id, amountCents);
  await shop.gateway.refund({ chargeId: order.chargeId, amountCents, key });
}

export async function refundOrder(shop, id, amountCents) {
  const order = getOrder(shop, id);
  if (!Number.isInteger(amountCents) || amountCents < 1) throw new ShopError(400, "bad_amount");
  if (!["paid", "partly_shipped", "shipped"].includes(order.status))
    throw new ShopError(409, "not_paid");
  if (order.refundedCents + amountCents > order.totalCents)
    throw new ShopError(409, "refund_too_large");
  await payBack(shop, order, amountCents, randomUUID());
  return getOrder(shop, id);
}
