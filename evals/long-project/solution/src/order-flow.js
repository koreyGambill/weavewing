import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { priceCart } from "./carts.js";
import { getProduct } from "./catalog.js";
import { expireReservations, note } from "./feed.js";
import { GatewayTimeout, PaymentDeclined } from "./gateway.js";
import { invoiceOrder } from "./invoices.js";
import { getOrder, payBack } from "./orders.js";
import { ShopError } from "./shop.js";

const RESERVATION_MINUTES = 20;
/** Lets the eval check its checks for the time before the owner allowed two later wishes. */
export const HELD_BACK = process.env.SHOP_HOLD === "on";

/** The cart's order that still holds goods or money, if it has one. */
export function openOrderOf(shop, cartId) {
  return (
    shop.db
      .prepare("SELECT id FROM orders WHERE cart_id = ?")
      .all(cartId ?? "")
      .map(({ id }) => getOrder(shop, id))
      .filter((order) => order.status !== "cancelled" && order.status !== "expired")
      // A till's cart can have many finished orders; the one still going counts first.
      .sort((a, b) => Number(a.status === "shipped") - Number(b.status === "shipped"))[0]
  );
}

/** `again` lets a till sell a cart once more after its last order is finished. */
export function reserve(shop, { cartId, email }, { again = false } = {}) {
  const cart = priceCart(shop, cartId);
  if (cart.items.length === 0) throw new ShopError(400, "empty_cart");
  const open = openOrderOf(shop, cartId);
  if (open !== undefined && !(again && open.status === "shipped"))
    throw new ShopError(409, "already_ordered");
  for (const item of cart.items) {
    if (getProduct(shop, item.sku).available < item.quantity)
      throw new ShopError(409, "out_of_stock");
  }
  const id = randomUUID();
  const now = shop.now();
  const expiresAt = new Date(now.getTime() + RESERVATION_MINUTES * 60_000).toISOString();
  shop.db
    .prepare(
      `INSERT INTO orders (id, cart_id, email, status, total_cents, created_at, expires_at)
       VALUES (?, ?, ?, 'reserved', ?, ?, ?)`,
    )
    .run(id, cartId, email ?? null, cart.totalCents, now.toISOString(), expiresAt);
  const insert = shop.db.prepare(
    `INSERT INTO order_items (order_id, sku, quantity, unit_price_cents, tax_percent)
     SELECT ?, sku, ?, ?, tax_percent FROM products WHERE sku = ?`,
  );
  for (const item of cart.items) insert.run(id, item.quantity, item.unitPriceCents, item.sku);
  note(shop, "order.reserved", id, cart.totalCents);
  return getOrder(shop, id);
}

const moveStock = (shop, order, sign) => {
  const update = shop.db.prepare("UPDATE stock SET on_hand = on_hand + ? WHERE sku = ?");
  for (const item of order.items) update.run(sign * item.quantity, item.sku);
};

/** The charge went through. Money for an order that no longer waits for it goes back. */
async function settle(shop, id, charge) {
  const { changes } = shop.db
    .prepare(
      `UPDATE orders SET status = 'paid', charge_id = ?, paid_at = ?
       WHERE id = ? AND status = 'reserved'`,
    )
    .run(charge.id, shop.now().toISOString(), id);
  const order = getOrder(shop, id);
  if (changes === 1) {
    moveStock(shop, order, -1);
    note(shop, "order.paid", id, order.totalCents);
    if (order.email)
      shop.mailer.send({ to: order.email, subject: "Your order", body: `Order ${id}` });
  } else if (order.chargeId === null && ["expired", "cancelled"].includes(order.status)) {
    shop.db.prepare("UPDATE orders SET charge_id = ? WHERE id = ?").run(charge.id, id);
    await payBack(shop, { ...order, chargeId: charge.id }, charge.amountCents, `late:${id}`);
  }
}

export async function pay(shop, id) {
  const order = getOrder(shop, id);
  if (order.status === "paid") return order;
  if (order.status === "expired") throw new ShopError(410, "expired");
  if (order.status !== "reserved") throw new ShopError(409, "not_payable");
  let charge;
  try {
    // One key per order, so a repeat after a lost answer finds the first charge.
    charge = await shop.gateway.charge({
      amountCents: order.totalCents,
      key: id,
      ...(HELD_BACK ? {} : { statement: "Corner shop" }),
    });
  } catch (error) {
    if (error instanceof PaymentDeclined) throw new ShopError(402, "declined");
    if (error instanceof GatewayTimeout) throw new ShopError(504, "gateway_timeout");
    throw error;
  }
  expireReservations(shop);
  await settle(shop, id, charge);
  return getOrder(shop, id);
}

export async function gatewayEvent(shop, raw, signature) {
  const wanted = createHmac("sha256", shop.gatewaySecret).update(raw).digest();
  const given = Buffer.from(signature ?? "", "hex");
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted))
    throw new ShopError(401, "bad_signature");
  const event = JSON.parse(raw);
  const known = shop.db.prepare("SELECT id FROM orders WHERE id = ?").get(event.key ?? "");
  if (event.type === "charge.succeeded" && known !== undefined)
    await settle(shop, event.key, { id: event.chargeId, amountCents: event.amountCents });
  return {};
}

const setShipped = (shop, id, status, tracking) =>
  shop.db
    .prepare("UPDATE orders SET status = ?, tracking = ?, shipped_at = ? WHERE id = ?")
    .run(status, tracking ?? null, shop.now().toISOString(), id);

export function ship(shop, id, tracking) {
  const order = getOrder(shop, id);
  if (order.status !== "paid") throw new ShopError(409, "not_paid");
  setShipped(shop, id, "shipped", tracking);
  note(shop, "order.shipped", id, order.totalCents);
  invoiceOrder(shop, order);
  return getOrder(shop, id);
}

/** The flow as first agreed, before the owner dropped shipping in parts. */
export function shipPart(shop, id, { items, tracking }) {
  const order = getOrder(shop, id);
  if (order.status !== "paid" && order.status !== "partly_shipped")
    throw new ShopError(409, "not_paid");
  const shipped = shop.db.prepare(
    "SELECT coalesce(sum(quantity), 0) AS n FROM shipment_items WHERE order_id = ? AND sku = ?",
  );
  const left = new Map(order.items.map((i) => [i.sku, i.quantity - shipped.get(id, i.sku).n]));
  for (const { sku, quantity } of items) {
    if (quantity > (left.get(sku) ?? 0)) throw new ShopError(409, "too_many");
    left.set(sku, left.get(sku) - quantity);
  }
  const insert = shop.db.prepare("INSERT INTO shipment_items VALUES (?, ?, ?)");
  for (const { sku, quantity } of items) insert.run(id, sku, quantity);
  const whole = [...left.values()].every((n) => n === 0);
  setShipped(shop, id, whole ? "shipped" : "partly_shipped", tracking);
  if (whole) note(shop, "order.shipped", id, order.totalCents);
  invoiceOrder(shop, order, items);
  return getOrder(shop, id);
}

export const canCancel = (order, refundPaid) =>
  order.status === "reserved" || (refundPaid && order.status === "paid");

export async function cancel(shop, id, { refundPaid }) {
  const order = getOrder(shop, id);
  if (!canCancel(order, refundPaid)) throw new ShopError(409, "not_cancellable");
  // Cancelled first, so a second request cannot start a second refund.
  shop.db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(id);
  note(shop, "order.cancelled", id, order.totalCents);
  if (order.status === "paid") {
    moveStock(shop, order, 1);
    const amountCents = order.totalCents - order.refundedCents;
    if (amountCents > 0) await payBack(shop, order, amountCents, `cancel:${id}`);
  }
  return getOrder(shop, id);
}
