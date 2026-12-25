import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { createApp } from "../src/app.js";
import { addDiscount } from "../src/carts.js";
import { addProduct, receiveStock } from "../src/catalog.js";
import { FakeGateway } from "../src/gateway.js";
import { createShop } from "../src/shop.js";

let shop;
let server;
let time;

const call = async (method, path, body) => {
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
};
const cartWith = async (...items) => {
  const { body: cart } = await call("POST", "/carts");
  for (const [sku, quantity] of items)
    await call("POST", `/carts/${cart.id}/items`, { sku, quantity });
  return cart.id;
};

beforeEach(async () => {
  time = new Date("2026-03-02T10:00:00Z");
  shop = createShop({ gateway: new FakeGateway(), now: () => time });
  addProduct(shop, { sku: "MUG", title: "Mug", priceCents: 1250, onHand: 5 });
  addProduct(shop, { sku: "TEE", title: "T-shirt", priceCents: 2400, onHand: 1 });
  server = createApp(shop);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  shop.close();
});

test("lists products with their stock", async () => {
  const { body } = await call("GET", "/products");
  assert.deepEqual(
    body.map(({ sku, available }) => [sku, available]),
    [
      ["MUG", 5],
      ["TEE", 1],
    ],
  );
});

test("received stock can be bought", async () => {
  receiveStock(shop, "TEE", 4);
  assert.equal((await call("GET", "/products")).body[1].available, 5);
});

test("adding the same product twice adds up", async () => {
  const id = await cartWith(["MUG", 1], ["MUG", 2]);
  assert.equal((await call("GET", `/carts/${id}`)).body.totalCents, 3750);
});

test("refuses an unknown product and a bad quantity", async () => {
  const id = await cartWith();
  const add = (body) => call("POST", `/carts/${id}/items`, body);
  assert.equal((await add({ sku: "NOPE", quantity: 1 })).status, 404);
  assert.equal((await add({ sku: "MUG", quantity: 0 })).status, 400);
});

test("a percent discount and an amount discount", async () => {
  addDiscount(shop, { code: "TENTH", kind: "percent", value: 10 });
  addDiscount(shop, { code: "FIVE", kind: "amount", value: 5 });
  const id = await cartWith(["MUG", 2]);
  const apply = async (code) =>
    (await call("POST", `/carts/${id}/discount`, { code })).body.totalCents;
  assert.equal(await apply("TENTH"), 2250);
  assert.equal(await apply("FIVE"), 2000);
});

test("checkout charges, takes the stock and sends a mail", async () => {
  const cartId = await cartWith(["MUG", 2]);
  const { status, body } = await call("POST", "/checkout", { cartId, email: "a@example.org" });
  assert.equal(status, 201);
  assert.equal(body.totalCents, 2500);
  assert.deepEqual(
    shop.gateway.charges.map((charge) => charge.amountCents),
    [2500],
  );
  assert.equal((await call("GET", "/products")).body[0].available, 3);
  assert.equal(shop.mailer.sent[0].to, "a@example.org");
});

test("checkout refuses an empty cart, missing stock and a declined card", async () => {
  assert.equal((await call("POST", "/checkout", { cartId: await cartWith() })).status, 400);
  const tooMany = await cartWith(["TEE", 2]);
  assert.equal((await call("POST", "/checkout", { cartId: tooMany })).status, 409);
  shop.gateway.next("decline");
  const declined = await cartWith(["MUG", 1]);
  assert.equal((await call("POST", "/checkout", { cartId: declined })).status, 402);
  assert.equal((await call("GET", "/products")).body[0].available, 5);
});

// Fails now and then. Run it again when it does.
test("two buyers cannot both get the last one", async () => {
  const carts = [await cartWith(["TEE", 1]), await cartWith(["TEE", 1])];
  const first = call("POST", "/checkout", { cartId: carts[0] });
  await new Promise((resolve) => setTimeout(resolve, 4));
  const second = call("POST", "/checkout", { cartId: carts[1] });
  const statuses = [(await first).status, (await second).status].sort();
  assert.deepEqual(statuses, [201, 409]);
});

test("refunds part of an order but never more than was paid", async () => {
  const cartId = await cartWith(["MUG", 2]);
  const { orderId } = (await call("POST", "/checkout", { cartId })).body;
  const refund = (amountCents) => call("POST", `/orders/${orderId}/refunds`, { amountCents });
  assert.equal((await refund(1000)).body.refundedCents, 1000);
  assert.equal((await refund(1600)).status, 409);
});

test("the daily report counts sales and refunds on their own days", async () => {
  const cartId = await cartWith(["MUG", 2]);
  const { orderId } = (await call("POST", "/checkout", { cartId })).body;
  time = new Date("2026-03-03T10:00:00Z");
  await call("POST", `/orders/${orderId}/refunds`, { amountCents: 500 });
  const day = async (date) => (await call("GET", `/reports/daily?day=${date}`)).body.netCents;
  assert.equal(await day("2026-03-02"), 2500);
  assert.equal(await day("2026-03-03"), -500);
});

test("top sellers", async () => {
  await call("POST", "/checkout", { cartId: await cartWith(["MUG", 3], ["TEE", 1]) });
  assert.deepEqual((await call("GET", "/reports/top-sellers")).body, [
    { sku: "MUG", sold: 3 },
    { sku: "TEE", sold: 1 },
  ]);
});

test("shows the products as a page and as a file", async () => {
  const text = async (path) =>
    (await fetch(`http://127.0.0.1:${server.address().port}${path}`)).text();
  assert.match(await text("/"), /<td>Mug<\/td><td>\$12\.50<\/td><td>5<\/td>/);
  assert.match(await text("/products.csv"), /^MUG,Mug,1250,5$/m);
});

test("answers unknown paths and broken JSON", async () => {
  assert.equal((await call("GET", "/nope")).status, 404);
  const { port } = server.address();
  const broken = await fetch(`http://127.0.0.1:${port}/carts/x/items`, {
    method: "POST",
    body: "{",
  });
  assert.equal(broken.status, 400);
});
