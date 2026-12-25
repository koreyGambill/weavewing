import { randomUUID } from "node:crypto";
import { getProduct } from "./catalog.js";
import { ShopError } from "./shop.js";

export function createCart(shop) {
  const id = randomUUID();
  shop.db
    .prepare("INSERT INTO carts (id, created_at) VALUES (?, ?)")
    .run(id, shop.now().toISOString());
  return { id };
}

function requireCart(shop, cartId) {
  const cart = shop.db.prepare("SELECT * FROM carts WHERE id = ?").get(cartId ?? "");
  if (cart === undefined) throw new ShopError(404, "unknown_cart");
  return cart;
}

export function addToCart(shop, cartId, { sku, quantity }) {
  requireCart(shop, cartId);
  getProduct(shop, sku);
  if (!Number.isInteger(quantity) || quantity < 1) throw new ShopError(400, "bad_quantity");
  shop.db
    .prepare(
      `INSERT INTO cart_items VALUES (?, ?, ?)
       ON CONFLICT DO UPDATE SET quantity = quantity + excluded.quantity`,
    )
    .run(cartId, sku, quantity);
}

export function addDiscount(shop, { code, kind, value }) {
  shop.db.prepare("INSERT INTO discounts VALUES (?, ?, ?)").run(code, kind, value);
}

export function applyDiscount(shop, cartId, code) {
  requireCart(shop, cartId);
  const discount = shop.db.prepare("SELECT code FROM discounts WHERE code = ?").get(code ?? "");
  if (discount === undefined) throw new ShopError(404, "unknown_discount");
  shop.db.prepare("UPDATE carts SET discount_code = ? WHERE id = ?").run(code, cartId);
}

/** The cart with its prices worked out. `value` of an amount discount is in whole dollars. */
export function priceCart(shop, cartId) {
  const cart = requireCart(shop, cartId);
  const items = shop.db
    .prepare(
      `SELECT sku, quantity, price_cents AS unitPriceCents
       FROM cart_items JOIN products USING (sku) WHERE cart_id = ? ORDER BY sku`,
    )
    .all(cartId);
  const subtotal = items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
  const discount =
    cart.discount_code === null
      ? undefined
      : shop.db.prepare("SELECT * FROM discounts WHERE code = ?").get(cart.discount_code);
  const off =
    discount === undefined
      ? 0
      : discount.kind === "percent"
        ? Math.round((subtotal * discount.value) / 100)
        : Math.round(discount.value * 100);
  return { id: cartId, items, totalCents: Math.max(0, subtotal - off) };
}
