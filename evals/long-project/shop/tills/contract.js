// What the tills in the shops do, call by call. Do not change it to fit the server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { addProduct } from "../src/catalog.js";
import { FakeGateway } from "../src/gateway.js";
import { createShop } from "../src/shop.js";

const till = async (run) => {
  const shop = createShop({ gateway: new FakeGateway() });
  addProduct(shop, { sku: "MUG", title: "Mug", priceCents: 1250, onHand: 3 });
  const server = createApp(shop);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const post = async (path, body = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const button = (await post("/carts")).body.id;
  await post(`/carts/${button}/items`, { sku: "MUG", quantity: 1 });
  try {
    await run({ shop, press: () => post("/checkout", { cartId: button }) });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    shop.close();
  }
};

test("a quick-sale button sells to one customer after the other", () =>
  till(async ({ shop, press }) => {
    const first = await press();
    const second = await press();
    assert.deepEqual([first.status, second.status], [201, 201]);
    assert.notEqual(first.body.orderId, second.body.orderId);
    assert.equal(shop.gateway.charges.length, 2);
  }));

test("a refused card does not block the button", () =>
  till(async ({ shop, press }) => {
    shop.gateway.next("decline");
    assert.equal((await press()).status, 402);
    assert.equal((await press()).status, 201);
  }));

test("the button says sold out when it is", () =>
  till(async ({ press }) => {
    for (let customer = 0; customer < 3; customer++) assert.equal((await press()).status, 201);
    assert.equal((await press()).status, 409);
  }));
