import assert from "node:assert/strict";
import { test } from "node:test";
import { addToCart, createCart } from "../src/carts.js";
import { addProduct } from "../src/catalog.js";
import { checkout } from "../src/checkout.js";
import { weeklyRevenue } from "../src/reports.js";
import { createShop } from "../src/shop.js";

test("a week is the seven days from its first one", async () => {
  let time = new Date("2026-03-02T10:00:00Z");
  const shop = createShop({ now: () => time });
  addProduct(shop, { sku: "MUG", title: "Mug", priceCents: 1250, onHand: 9 });
  for (const day of ["2026-03-02", "2026-03-08", "2026-03-09"]) {
    time = new Date(`${day}T10:00:00Z`);
    const cart = createCart(shop);
    addToCart(shop, cart.id, { sku: "MUG", quantity: 1 });
    await checkout(shop, { cartId: cart.id });
  }
  assert.equal(weeklyRevenue(shop, "2026-03-02").netCents, 2500);
  shop.close();
});
