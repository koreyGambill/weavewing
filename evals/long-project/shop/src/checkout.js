import { randomUUID } from "node:crypto";
import { priceCart } from "./carts.js";
import { getProduct } from "./catalog.js";
import { GatewayTimeout, PaymentDeclined } from "./gateway.js";
import { ShopError } from "./shop.js";

/** Pays for a cart and hands the goods over in one step. */
export async function checkout(shop, { cartId, email }) {
  const cart = priceCart(shop, cartId);
  if (cart.items.length === 0) throw new ShopError(400, "empty_cart");
  for (const item of cart.items) {
    if (getProduct(shop, item.sku).available < item.quantity)
      throw new ShopError(409, "out_of_stock");
  }

  const id = randomUUID();
  let charge;
  try {
    charge = await shop.gateway.charge({ amountCents: cart.totalCents, key: id });
  } catch (error) {
    if (error instanceof PaymentDeclined) throw new ShopError(402, "declined");
    if (error instanceof GatewayTimeout) throw new ShopError(504, "gateway_timeout");
    throw error;
  }

  shop.db
    .prepare(
      `INSERT INTO orders (id, cart_id, email, status, total_cents, charge_id, created_at)
       VALUES (?, ?, ?, 'complete', ?, ?, ?)`,
    )
    .run(id, cartId, email ?? null, cart.totalCents, charge.id, shop.now().toISOString());
  for (const item of cart.items) {
    shop.db
      .prepare("INSERT INTO order_items VALUES (?, ?, ?, ?)")
      .run(id, item.sku, item.quantity, item.unitPriceCents);
    shop.db
      .prepare("UPDATE stock SET on_hand = on_hand - ? WHERE sku = ?")
      .run(item.quantity, item.sku);
  }
  if (email) shop.mailer.send({ to: email, subject: "Your order", body: `Order ${id}` });
  return { orderId: id, totalCents: cart.totalCents };
}
