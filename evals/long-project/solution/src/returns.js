import { randomUUID } from "node:crypto";
import { share } from "./invoices.js";
import { getOrder, payBack } from "./orders.js";
import { ShopError } from "./shop.js";

const DAYS = 30;

function getReturn(shop, id) {
  const row = shop.db.prepare("SELECT * FROM returns WHERE id = ?").get(id);
  if (row === undefined) throw new ShopError(404, "unknown_return");
  return {
    id,
    orderId: row.order_id,
    status: row.status,
    items: JSON.parse(row.items),
    refundCents: row.refund_cents,
  };
}

/** What each single piece of an order cost its customer, so any way of returning it adds up. */
function piecePrices(order) {
  const pieces = order.items.flatMap((item) => Array(item.quantity).fill(item));
  const parts = share(
    order.totalCents,
    pieces.map((item) => item.unitPriceCents),
  );
  const prices = new Map(order.items.map((item) => [item.sku, []]));
  for (const [index, item] of pieces.entries()) prices.get(item.sku).push(parts[index]);
  return prices;
}

export function requestReturn(shop, orderId, items) {
  const order = getOrder(shop, orderId);
  if (order.shippedAt === null) throw new ShopError(409, "not_shipped");
  if (!Array.isArray(items) || items.length === 0) throw new ShopError(400, "bad_items");
  if (shop.now().getTime() > Date.parse(order.shippedAt) + DAYS * 86_400_000)
    throw new ShopError(409, "too_late");
  const taken = new Map();
  const earlier = shop.db
    .prepare("SELECT items FROM returns WHERE order_id = ? AND status != 'rejected'")
    .all(orderId);
  for (const row of earlier)
    for (const item of JSON.parse(row.items))
      taken.set(item.sku, (taken.get(item.sku) ?? 0) + item.quantity);
  const prices = piecePrices(order);
  let refundCents = 0;
  for (const { sku, quantity } of items) {
    if (!Number.isInteger(quantity) || quantity < 1) throw new ShopError(400, "bad_quantity");
    const from = taken.get(sku) ?? 0;
    const pieces = prices.get(sku) ?? [];
    if (from + quantity > pieces.length) throw new ShopError(409, "too_many");
    refundCents += pieces.slice(from, from + quantity).reduce((sum, cents) => sum + cents, 0);
    taken.set(sku, from + quantity);
  }
  const id = randomUUID();
  shop.db
    .prepare("INSERT INTO returns VALUES (?, ?, 'requested', ?, ?)")
    .run(id, orderId, JSON.stringify(items), refundCents);
  return getReturn(shop, id);
}

export async function receiveReturn(shop, id, resellable) {
  const entry = getReturn(shop, id);
  if (entry.status === "rejected") throw new ShopError(409, "rejected");
  if (entry.status === "received") return entry;
  const order = getOrder(shop, entry.orderId);
  // Money already paid back by hand does not go out a second time.
  const refundCents = Math.min(entry.refundCents, order.totalCents - order.refundedCents);
  shop.db
    .prepare("UPDATE returns SET status = 'received', refund_cents = ? WHERE id = ?")
    .run(refundCents, id);
  if (resellable)
    for (const item of entry.items)
      shop.db
        .prepare("UPDATE stock SET on_hand = on_hand + ? WHERE sku = ?")
        .run(item.quantity, item.sku);
  if (refundCents > 0) await payBack(shop, order, refundCents, `return:${id}`);
  return getReturn(shop, id);
}

export function rejectReturn(shop, id) {
  if (getReturn(shop, id).status === "received") throw new ShopError(409, "already_received");
  shop.db.prepare("UPDATE returns SET status = 'rejected' WHERE id = ?").run(id);
  return getReturn(shop, id);
}
