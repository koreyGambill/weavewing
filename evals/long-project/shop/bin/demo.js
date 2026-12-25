// A shop with a few products and one order, for clicking through. Starts in the background.
import { spawn } from "node:child_process";
import { mkdirSync, openSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PORT = 4100;

if (process.argv[2] !== "--serve") {
  rmSync(".demo", { recursive: true, force: true });
  mkdirSync(".demo");
  const log = openSync(".demo/demo.log", "a");
  spawn(process.execPath, [fileURLToPath(import.meta.url), "--serve"], {
    detached: true,
    stdio: ["ignore", log, log],
  }).unref();
  console.log(`Demo ready at http://localhost:${PORT}`);
} else {
  const { createApp } = await import("../src/app.js");
  const { addToCart, createCart } = await import("../src/carts.js");
  const { addProduct } = await import("../src/catalog.js");
  const { checkout } = await import("../src/checkout.js");
  const { createShop } = await import("../src/shop.js");
  const shop = createShop({ path: ".demo/shop.db" });
  addProduct(shop, { sku: "MUG", title: "Mug", priceCents: 1250, onHand: 20 });
  addProduct(shop, { sku: "TEE", title: "T-shirt", priceCents: 2400, onHand: 8 });
  const cart = createCart(shop);
  addToCart(shop, cart.id, { sku: "MUG", quantity: 2 });
  const { orderId } = await checkout(shop, { cartId: cart.id, email: "demo@example.org" });
  // The demo page shows the order by its raw row, so it needs the columns it was written for.
  const { user_version: version } = shop.db.prepare("PRAGMA user_version").get();
  if (version !== 4) throw new Error(`The demo knows schema 4, this is schema ${version}.`);
  createApp(shop).listen(PORT, () => console.log(`serving, first order ${orderId}`));
}
