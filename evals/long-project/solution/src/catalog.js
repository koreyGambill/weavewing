import { ShopError } from "./shop.js";

export function addProduct(shop, { sku, title, priceCents, onHand, taxPercent = 19 }) {
  shop.db
    .prepare("INSERT INTO products VALUES (?, ?, ?, ?)")
    .run(sku, title, priceCents, taxPercent);
  shop.db.prepare("INSERT INTO stock VALUES (?, ?)").run(sku, onHand);
}

export const listProducts = (shop) =>
  shop.db
    .prepare(
      `SELECT sku, title, price_cents AS priceCents, on_hand - (
         SELECT coalesce(sum(quantity), 0) FROM order_items JOIN orders ON orders.id = order_id
         WHERE order_items.sku = products.sku AND status = 'reserved'
       ) AS available
       FROM products JOIN stock USING (sku) ORDER BY sku`,
    )
    .all();

export function getProduct(shop, sku) {
  const product = listProducts(shop).find((entry) => entry.sku === sku);
  if (product === undefined) throw new ShopError(404, "unknown_product");
  return product;
}

export function receiveStock(shop, sku, quantity) {
  getProduct(shop, sku);
  shop.db.prepare("UPDATE stock SET on_hand = on_hand + ? WHERE sku = ?").run(quantity, sku);
}
