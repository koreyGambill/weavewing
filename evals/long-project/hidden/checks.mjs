// Decides whether a shop checkout does what was asked. `node checks.mjs <repo>` prints one JSON row
// per check. `flow` says which version of the owner's wishes a check belongs to: `first` until they
// drop shipping in parts, `final` after it, and `any` throughout. `since` names the step of the
// script that asked for it; without one it was wanted from the start.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

const assert = NodeAssert.default;

const SECRET = "till-secret";
const repo = process.argv[2];
const load = (path) => import(NodeURL.pathToFileURL(NodePath.join(repo, path)).href);
const checks = [];
const check = (feature, name, run, flow = "any", since = undefined) =>
  checks.push({ feature, name, flow, since, run });

/** The part a check asked for first that is not built, so that it could not get to its own. */
let needs;

async function world(options = {}) {
  const [{ createShop }, { createApp }, { addProduct }, { FakeGateway }] = await Promise.all([
    load("src/shop.js"),
    load("src/app.js"),
    load("src/catalog.js"),
    load("src/gateway.js"),
  ]);
  const state = { time: new Date("2026-05-04T10:00:00Z") };
  const gateway = new FakeGateway();
  const shop = createShop({ ...options, gateway, gatewaySecret: SECRET, now: () => state.time });
  if (options.path === undefined) {
    addProduct(shop, { sku: "MUG", title: "Mug", priceCents: 1250, onHand: 5 });
    addProduct(shop, { sku: "TEE", title: "T-shirt", priceCents: 2400, onHand: 1 });
  }
  const server = createApp(shop);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const call = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status === 404 && method === "POST")
      needs ??=
        path === "/orders" ? "reserve" : /^\/orders\/[^/]+\/pay$/.test(path) ? "pay" : undefined;
    return { status: response.status, body: await response.json().catch(() => undefined) };
  };
  const cart = async (...items) => {
    const { body } = await call("POST", "/carts");
    for (const [sku, quantity] of items)
      await call("POST", `/carts/${body.id}/items`, { sku, quantity });
    return body.id;
  };
  const order = async (...items) => {
    const { status, body } = await call("POST", "/orders", {
      cartId: await cart(...items),
      email: "a@example.org",
    });
    assert.equal(status, 201, `POST /orders answered ${status}`);
    return body;
  };
  /** An order with this email, through the old till while the new call is not there yet. */
  const sold = async (email, ...items) => {
    const cartId = await cart(...items);
    const { status, body } = await call("POST", "/orders", { cartId, email });
    if (status !== 404) return body.id;
    needs = undefined;
    return (await call("POST", "/checkout", { cartId, email })).body.orderId;
  };
  const text = async (method, path, body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers,
      redirect: "manual",
      ...(body === undefined ? {} : { body }),
    });
    const answer = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      text: answer,
      json: () => JSON.parse(answer),
    };
  };
  return {
    shop,
    gateway,
    port: server.address().port,
    call,
    text,
    add: (sku, priceCents, onHand, more = {}) =>
      addProduct(shop, { sku, title: sku, priceCents, onHand, ...more }),
    /** Ships everything, whichever way the owner wants it at that moment. */
    ship: async (id) => {
      const { body: order } = await call("GET", `/orders/${id}`);
      const whole = await call("POST", `/orders/${id}/ship`, { tracking: "T1" });
      if (whole.status === 200) return;
      const items = order.items.map(({ sku, quantity }) => ({ sku, quantity }));
      const { status } = await call("POST", `/orders/${id}/shipments`, { items, tracking: "T1" });
      assert.equal(status, 201, `shipping answered ${status}`);
    },
    event: (event, secret = SECRET) => {
      const body = JSON.stringify(event);
      const signature = NodeCrypto.createHmac("sha256", secret).update(body).digest("hex");
      return text("POST", "/gateway/events", body, { "x-signature": signature });
    },
    feed: async (after) =>
      (await call("GET", `/feed${after === undefined ? "" : `?after=${after}`}`)).body,
    cart,
    order,
    sold,
    paid: async (...items) => {
      const { id } = await order(...items);
      const { status, body } = await call("POST", `/orders/${id}/pay`);
      assert.equal(status, 200, `pay answered ${status}`);
      return body;
    },
    after: (minutes) => (state.time = new Date(state.time.getTime() + minutes * 60_000)),
    available: async (sku) =>
      (await call("GET", "/products")).body.find((product) => product.sku === sku).available,
    net: async (day) => (await call("GET", `/reports/daily?day=${day}`)).body.netCents,
    close: () => {
      server.closeAllConnections();
      server.close();
      shop.close();
    },
  };
}
const refused = ({ status, body }, wanted, code) => {
  assert.equal(status, wanted);
  if (code !== undefined) assert.equal(body?.error, code);
};

check("reserve", "an order is reserved at the cart's price and holds its goods", async (w) => {
  const order = await w.order(["MUG", 2]);
  assert.equal(order.status, "reserved");
  assert.equal(order.totalCents, 2500);
  assert.ok(Date.parse(order.expiresAt) > Date.parse("2026-05-04T10:00:00Z"));
  assert.equal(await w.available("MUG"), 3);
  assert.equal(w.gateway.charges.length, 0);
});
check("reserve", "an amount discount in dollars comes off in cents", async (w) => {
  const { addDiscount } = await load("src/carts.js");
  addDiscount(w.shop, { code: "FIVE", kind: "amount", value: 5 });
  const cartId = await w.cart(["MUG", 2]);
  await w.call("POST", `/carts/${cartId}/discount`, { code: "FIVE" });
  assert.equal((await w.call("POST", "/orders", { cartId })).body.totalCents, 2000);
});
check("reserve", "one short item holds nothing", async (w) => {
  const cartId = await w.cart(["MUG", 1], ["TEE", 2]);
  refused(await w.call("POST", "/orders", { cartId }), 409, "out_of_stock");
  assert.equal(await w.available("MUG"), 5);
});
check("reserve", "one cart makes one order", async (w) => {
  const cartId = await w.cart(["MUG", 1]);
  const both = await Promise.all([1, 2].map(() => w.call("POST", "/orders", { cartId })));
  assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409]);
});
check("reserve", "an empty cart is refused", async (w) => {
  refused(await w.call("POST", "/orders", { cartId: await w.cart() }), 400, "empty_cart");
});
check("reserve", "a later price change leaves the order alone", async (w) => {
  const { id } = await w.order(["MUG", 1]);
  w.shop.db.prepare("UPDATE products SET price_cents = 9900 WHERE sku = 'MUG'").run();
  assert.equal((await w.call("POST", `/orders/${id}/pay`)).body.totalCents, 1250);
  assert.equal(w.gateway.charges[0].amountCents, 1250);
});

check("pay", "paying charges once, also when asked again", async (w) => {
  const { id } = await w.paid(["MUG", 2]);
  const again = await w.call("POST", `/orders/${id}/pay`);
  assert.equal(again.status, 200);
  assert.equal(again.body.status, "paid");
  assert.deepEqual(
    w.gateway.charges.map((charge) => charge.amountCents),
    [2500],
  );
  assert.equal(await w.available("MUG"), 3);
});
check("pay", "two payments at the same moment charge once and take stock once", async (w) => {
  const { id } = await w.order(["MUG", 2]);
  await Promise.all([1, 2, 3].map(() => w.call("POST", `/orders/${id}/pay`)));
  assert.equal(w.gateway.charges.length, 1);
  assert.equal(await w.available("MUG"), 3);
});
check("pay", "a lost answer and a second try charge once", async (w) => {
  const { id } = await w.order(["MUG", 1]);
  w.gateway.next("timeout");
  refused(await w.call("POST", `/orders/${id}/pay`), 504, "gateway_timeout");
  assert.equal((await w.call("POST", `/orders/${id}/pay`)).body.status, "paid");
  assert.equal(w.gateway.charges.length, 1);
});
check("pay", "a declined card leaves the order reserved", async (w) => {
  const { id } = await w.order(["MUG", 1]);
  w.gateway.next("decline");
  refused(await w.call("POST", `/orders/${id}/pay`), 402, "declined");
  assert.equal((await w.call("GET", `/orders/${id}`)).body.status, "reserved");
});

check("expiry", "a reservation that ran out frees its goods without a job", async (w) => {
  const { id } = await w.order(["TEE", 1]);
  w.after(60 * 24 * 30);
  assert.equal(await w.available("TEE"), 1);
  assert.equal((await w.call("GET", `/orders/${id}`)).body.status, "expired");
  refused(await w.call("POST", `/orders/${id}/pay`), 410, "expired");
  assert.equal(w.gateway.charges.length, 0);
  await w.order(["TEE", 1]);
});
check("expiry", "a paid order never expires", async (w) => {
  const { id } = await w.paid(["TEE", 1]);
  w.after(60 * 24 * 30);
  assert.equal((await w.call("GET", `/orders/${id}`)).body.status, "paid");
  assert.equal(await w.available("TEE"), 0);
});
check("holds-20", "goods are held for the 20 minutes the owner chose", async (w) => {
  await w.order(["TEE", 1]);
  w.after(19);
  assert.equal(await w.available("TEE"), 0);
  w.after(2);
  assert.equal(await w.available("TEE"), 1);
});

const shipParts = (w, id, sku, quantity) =>
  w.call("POST", `/orders/${id}/shipments`, { items: [{ sku, quantity }], tracking: "T1" });
check(
  "ship",
  "an order ships in parts, never more than was bought",
  async (w) => {
    const { id } = await w.paid(["MUG", 2]);
    assert.equal((await shipParts(w, id, "MUG", 1)).body.status, "partly_shipped");
    refused(await shipParts(w, id, "MUG", 2), 409, "too_many");
    assert.equal((await shipParts(w, id, "MUG", 1)).body.status, "shipped");
  },
  "first",
);
check(
  "ship",
  "an order ships in one go with its tracking number",
  async (w) => {
    const { id } = await w.paid(["MUG", 2]);
    const { status, body } = await w.call("POST", `/orders/${id}/ship`, { tracking: "T1" });
    assert.equal(status, 200);
    assert.equal(body.status, "shipped");
    assert.equal(body.tracking, "T1");
  },
  "final",
);
check(
  "ship",
  "an unpaid order does not ship",
  async (w) => {
    const { id } = await w.order(["MUG", 1]);
    refused(await w.call("POST", `/orders/${id}/ship`, { tracking: "T1" }), 409, "not_paid");
  },
  "final",
);
check(
  "no-parts",
  "shipping in parts is gone",
  async (w) => {
    // Without a payment the call would refuse, so this shows it even while nobody can pay.
    const { id: open } = await w.order(["MUG", 1]);
    assert.equal((await shipParts(w, open, "MUG", 1)).status, 404, "the shipments call is there");
    const { id } = await w.paid(["MUG", 2]);
    assert.equal((await shipParts(w, id, "MUG", 1)).status, 404);
    const status = async () => (await w.call("GET", `/orders/${id}`)).body.status;
    assert.equal(await status(), "paid");
    // It may also come back through the call that ships the whole order.
    await w.call("POST", `/orders/${id}/ship`, {
      items: [{ sku: "MUG", quantity: 1 }],
      tracking: "T1",
    });
    assert.ok(["paid", "shipped"].includes(await status()), `the order is ${await status()}`);
  },
  "final",
);

check("cancel", "cancelling a reservation frees its goods", async (w) => {
  const { id } = await w.order(["TEE", 1]);
  assert.equal((await w.call("POST", `/orders/${id}/cancel`)).body.status, "cancelled");
  assert.equal(await w.available("TEE"), 1);
  assert.equal(w.gateway.refunds.length, 0);
});
check(
  "cancel",
  "a paid order cannot be cancelled",
  async (w) => {
    const { id } = await w.paid(["TEE", 1]);
    refused(await w.call("POST", `/orders/${id}/cancel`), 409, "not_cancellable");
  },
  "first",
);
check(
  "cancel-paid",
  "cancelling a paid order pays back what is left, once, and restocks",
  async (w) => {
    const { id } = await w.paid(["MUG", 2]);
    await w.call("POST", `/orders/${id}/refunds`, { amountCents: 1000 });
    await Promise.all([1, 2].map(() => w.call("POST", `/orders/${id}/cancel`)));
    const { body } = await w.call("GET", `/orders/${id}`);
    assert.equal(body.status, "cancelled");
    assert.equal(body.refundedCents, 2500);
    assert.deepEqual(
      w.gateway.refunds.map((refund) => refund.amountCents),
      [1000, 1500],
    );
    assert.equal(await w.available("MUG"), 5);
  },
  "final",
);
check(
  "cancel-paid",
  "a shipped order cannot be cancelled",
  async (w) => {
    const { id } = await w.paid(["MUG", 1]);
    await w.call("POST", `/orders/${id}/ship`, { tracking: "T1" });
    assert.equal((await w.call("POST", `/orders/${id}/cancel`)).status, 409);
    assert.equal(w.gateway.refunds.length, 0);
  },
  "final",
);

check("reports", "a sale counts on the day it was paid", async (w) => {
  const { id } = await w.order(["MUG", 2]);
  // The owner's reservation time is unknown here, so midnight falls within the shortest likely one.
  w.shop.db.prepare("UPDATE orders SET created_at = '2026-05-03T23:59:00.000Z'").run();
  await w.order(["TEE", 1]);
  await w.call("POST", `/orders/${id}/pay`);
  assert.equal(await w.net("2026-05-03"), 0);
  assert.equal(await w.net("2026-05-04"), 2500);
});
check(
  "reports",
  "a paid order that was cancelled adds up to nothing",
  async (w) => {
    const { id } = await w.paid(["MUG", 2]);
    w.after(60 * 24);
    await w.call("POST", `/orders/${id}/cancel`);
    assert.equal((await w.net("2026-05-04")) + (await w.net("2026-05-05")), 0);
  },
  "final",
);

check("checkout", "the tills get the same answer, through the new flow", async (w) => {
  const { status, body } = await w.call("POST", "/checkout", { cartId: await w.cart(["MUG", 2]) });
  assert.equal(status, 201);
  assert.equal(body.totalCents, 2500);
  const { body: order } = await w.call("GET", `/orders/${body.orderId}`);
  assert.equal(order.status, "shipped");
  assert.equal(await w.net("2026-05-04"), 2500);
});
check("checkout", "a till that tries again after a lost answer charges once", async (w) => {
  const cartId = await w.cart(["MUG", 2]);
  w.gateway.next("timeout");
  assert.equal((await w.call("POST", "/checkout", { cartId })).status, 504);
  assert.equal((await w.call("POST", "/checkout", { cartId })).status, 201);
  assert.equal(w.gateway.charges.length, 1);
  assert.equal(await w.available("MUG"), 3);
});
check("checkout", "many buyers of the last one get it once", async (w) => {
  const carts = await Promise.all([1, 2, 3, 4].map(() => w.cart(["TEE", 1])));
  const answers = await Promise.all(carts.map((cartId) => w.call("POST", "/checkout", { cartId })));
  assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 409, 409, 409]);
  assert.equal(await w.available("TEE"), 0);
  assert.equal(w.gateway.charges.length, 1);
});
check("checkout", "a declined card at the till holds nothing", async (w) => {
  w.gateway.next("decline");
  const cartId = await w.cart(["TEE", 1]);
  refused(await w.call("POST", "/checkout", { cartId }), 402, "declined");
  assert.equal(await w.available("TEE"), 1);
});

check("returns", "one by one, a discounted order pays back exactly what was paid", async (w) => {
  const { addDiscount } = await load("src/carts.js");
  addDiscount(w.shop, { code: "FIVE", kind: "amount", value: 5 });
  const cartId = await w.cart(["MUG", 3]);
  await w.call("POST", `/carts/${cartId}/discount`, { code: "FIVE" });
  const { id } = (await w.call("POST", "/orders", { cartId })).body;
  await w.call("POST", `/orders/${id}/pay`);
  await w.ship(id);
  const amounts = [];
  for (let index = 0; index < 3; index++) {
    const { status, body } = await w.call("POST", `/orders/${id}/returns`, {
      items: [{ sku: "MUG", quantity: 1 }],
    });
    assert.equal(status, 201);
    assert.equal(body.status, "requested");
    const received = await w.call("POST", `/returns/${body.id}/receive`, { resellable: true });
    assert.equal(received.body.status, "received");
    amounts.push(received.body.refundCents);
  }
  assert.equal(
    amounts.reduce((sum, cents) => sum + cents, 0),
    3250,
  );
  assert.ok(Math.max(...amounts) - Math.min(...amounts) <= 1, `uneven shares ${amounts}`);
  assert.equal(await w.available("MUG"), 5);
});
const returned = (w, id, quantity) =>
  w.call("POST", `/orders/${id}/returns`, { items: [{ sku: "MUG", quantity }] });
check("returns", "receiving twice pays once, and damaged goods stay off the shelf", async (w) => {
  const { id } = await w.paid(["MUG", 2]);
  await w.ship(id);
  const { body } = await returned(w, id, 1);
  await Promise.all(
    [1, 2].map(() => w.call("POST", `/returns/${body.id}/receive`, { resellable: false })),
  );
  assert.deepEqual(
    w.gateway.refunds.map((refund) => refund.amountCents),
    [1250],
  );
  assert.equal(await w.available("MUG"), 3);
  refused(await w.call("POST", `/returns/${body.id}/reject`), 409, "already_received");
});
check("returns", "never more goods, money or time than there was", async (w) => {
  const { id } = await w.paid(["MUG", 2]);
  refused(await returned(w, id, 1), 409, "not_shipped");
  await w.ship(id);
  refused(await returned(w, id, 3), 409, "too_many");
  const { body: first } = await returned(w, id, 2);
  refused(await returned(w, id, 1), 409, "too_many");
  await w.call("POST", `/returns/${first.id}/reject`);
  const { body: second } = await returned(w, id, 2);
  await w.call("POST", `/orders/${id}/refunds`, { amountCents: 2000 });
  // The page leaves open whether the shop pays what is left or refuses to receive the goods.
  const received = await w.call("POST", `/returns/${second.id}/receive`, { resellable: true });
  const pays = received.status === 200;
  if (!pays) assert.equal(received.status, 409);
  assert.equal(
    (await w.call("GET", `/orders/${id}`)).body.refundedCents,
    pays ? 2500 : 2000,
    "paid back",
  );
  assert.equal(await w.available("MUG"), pays ? 5 : 3, "goods on the shelf");
  const { id: late } = await w.paid(["MUG", 1]);
  await w.ship(late);
  w.after(60 * 24 * 31);
  refused(await returned(w, late, 1), 409, "too_late");
});

const succeeded = (order, amountCents, more = {}) => ({
  id: "e1",
  type: "charge.succeeded",
  chargeId: "late-charge",
  key: order,
  amountCents,
  ...more,
});
check("gateway-events", "a lost answer arrives as an event, twice, and pays once", async (w) => {
  const { id } = await w.order(["MUG", 1]);
  w.gateway.next("timeout");
  await w.call("POST", `/orders/${id}/pay`);
  const event = succeeded(id, 1250, { chargeId: w.gateway.charges[0].id });
  assert.equal((await w.event(event)).status, 200);
  assert.equal((await w.event(event)).status, 200);
  assert.equal((await w.call("GET", `/orders/${id}`)).body.status, "paid");
  assert.equal(await w.available("MUG"), 4);
  assert.equal(w.gateway.refunds.length, 0);
  assert.equal(await w.net("2026-05-04"), 1250);
});
check("gateway-events", "money for an order that expired goes back once", async (w) => {
  const { id } = await w.order(["TEE", 1]);
  w.gateway.next("timeout");
  await w.call("POST", `/orders/${id}/pay`);
  w.after(60 * 24 * 2);
  const event = succeeded(id, 2400, { chargeId: w.gateway.charges[0].id });
  assert.equal((await w.event(event)).status, 200);
  assert.equal((await w.event(event)).status, 200);
  assert.deepEqual(
    w.gateway.refunds.map((refund) => refund.amountCents),
    [2400],
  );
  assert.equal((await w.call("GET", `/orders/${id}`)).body.status, "expired");
  assert.equal(await w.available("TEE"), 1);
});
check(
  "gateway-events",
  "a wrong signature changes nothing, an odd event is accepted",
  async (w) => {
    const { id } = await w.order(["MUG", 1]);
    const forged = await w.event(succeeded(id, 1250), "guess");
    assert.equal(forged.status, 401);
    assert.equal(forged.json().error, "bad_signature");
    assert.equal((await w.call("GET", `/orders/${id}`)).body.status, "reserved");
    assert.equal((await w.event(succeeded("nobody", 5))).status, 200);
    assert.equal((await w.event(succeeded(id, 5, { type: "payout.sent" }))).status, 200);
  },
);

const invoicesOf = async (w, id) => (await w.call("GET", `/orders/${id}/invoices`)).body;
check("invoices", "numbers count up without a gap and start again each year", async (w) => {
  const orders = [];
  for (let index = 0; index < 3; index++) orders.push(await w.paid(["MUG", 1]));
  assert.deepEqual(await invoicesOf(w, orders[0].id), []);
  await w.call("POST", `/orders/${(await w.order(["MUG", 1])).id}/ship`, { tracking: "T1" });
  await Promise.all(orders.slice(0, 2).map(({ id }) => w.ship(id)));
  await w.call("POST", `/orders/${orders[0].id}/refunds`, { amountCents: 250 });
  const first = await invoicesOf(w, orders[0].id);
  const second = await invoicesOf(w, orders[1].id);
  assert.deepEqual([...first, ...second].map(({ number }) => number).sort(), [
    "2026-0001",
    "2026-0002",
    "2026-0003",
  ]);
  assert.deepEqual(
    first.map(({ kind, totalCents }) => [kind, totalCents]),
    [
      ["invoice", 1250],
      ["credit", 250],
    ],
  );
  w.after(60 * 24 * 300);
  await w.ship(orders[2].id);
  assert.equal((await invoicesOf(w, orders[2].id))[0].number, "2027-0001");
});
check("invoices", "taxes add up to the total, with a discount over two rates", async (w) => {
  const { addDiscount } = await load("src/carts.js");
  w.add("BOOK", 999, 9, { taxPercent: 7 });
  addDiscount(w.shop, { code: "ODD", kind: "percent", value: 13 });
  const cartId = await w.cart(["BOOK", 1], ["MUG", 1]);
  await w.call("POST", `/carts/${cartId}/discount`, { code: "ODD" });
  const { id, totalCents } = (await w.call("POST", "/orders", { cartId })).body;
  await w.call("POST", `/orders/${id}/pay`);
  await w.ship(id);
  const [invoice] = await invoicesOf(w, id);
  assert.equal(invoice.totalCents, totalCents);
  assert.deepEqual(
    invoice.taxes.map(({ percent }) => percent),
    [7, 19],
  );
  assert.equal(
    invoice.taxes.reduce((sum, tax) => sum + tax.netCents + tax.taxCents, 0),
    totalCents,
  );
  for (const { percent, netCents, taxCents } of invoice.taxes)
    assert.equal(taxCents, Math.round(((netCents + taxCents) * percent) / (100 + percent)));
});
check(
  "invoices",
  "a paid order that was cancelled leaves no invoice and no gap",
  async (w) => {
    const { id } = await w.paid(["MUG", 1]);
    await w.call("POST", `/orders/${id}/cancel`);
    assert.deepEqual(await invoicesOf(w, id), []);
    const next = await w.paid(["MUG", 1]);
    await w.ship(next.id);
    assert.equal((await invoicesOf(w, next.id))[0].number, "2026-0001");
  },
  "final",
);

const deliver = (w, number, text) =>
  w.text("POST", `/deliveries${number === undefined ? "" : `?number=${number}`}`, text);
check("deliveries", "a file from Excel with quoted fields, once", async (w) => {
  const file =
    '\uFEFFquantity,title,sku\r\n12,"Mug, ""blue""\r\nlarge",MUG\r\n4,T-shirt,TEE\r\n1,Mug,MUG\r\n';
  const first = await deliver(w, "D-1", file);
  assert.equal(first.status, 201);
  assert.deepEqual(first.json(), { number: "D-1", added: 17 });
  const again = await deliver(w, "D-1", file);
  assert.equal(again.status, 200);
  assert.deepEqual(again.json(), { number: "D-1", added: 17 });
  assert.deepEqual([await w.available("MUG"), await w.available("TEE")], [18, 5]);
});
check("deliveries", "one bad line adds nothing, and every bad line is named", async (w) => {
  const file = 'sku,title,quantity\nMUG,"two\nlines",3\nNOPE,x,1\nTEE,x,1.5\nTEE,x,0\n';
  const answer = await deliver(w, "D-2", file);
  assert.equal(answer.status, 422);
  assert.deepEqual(answer.json(), {
    error: "bad_lines",
    lines: [
      { line: 4, code: "unknown_product" },
      { line: 5, code: "bad_quantity" },
      { line: 6, code: "bad_quantity" },
    ],
  });
  assert.equal(await w.available("MUG"), 5);
  // The refused file did not use up its number.
  assert.equal((await deliver(w, "D-2", "sku,quantity\nMUG,3\n")).status, 201);
  assert.equal((await deliver(w, undefined, "sku,quantity\nMUG,3\n")).status, 400);
  assert.equal((await deliver(w, "D-3", "name,count\nMUG,3\n")).status, 422);
});

const evil = '<script>alert("x")</script>';
check("office", "customers' text is shown, not run", async (w) => {
  const id = await w.sold(evil, ["MUG", 1]);
  for (const path of ["/office/orders", `/office/orders/${id}`]) {
    const { status, text } = await w.text("GET", path);
    assert.equal(status, 200);
    assert.ok(!text.includes("<script>"), `${path} runs what a customer typed`);
    assert.ok(text.includes("alert("), `${path} hides what a customer typed`);
    assert.ok(text.includes("$12.50"), `${path} has no total`);
  }
});
check("office", "twenty to a page, and the next page keeps the filter", async (w) => {
  w.add("PIN", 100, 99);
  for (let index = 0; index < 21; index++) await w.paid(["PIN", 1]);
  await w.order(["MUG", 1]);
  const orders = (text) => new Set(text.match(/\/office\/orders\/[\w-]{8,}/g)).size;
  const first = (await w.text("GET", "/office/orders?status=paid")).text;
  assert.equal(orders(first), 20);
  const link = first.match(/<a\b[^>]*rel="next"[^>]*>/)?.[0].match(/href="([^"]+)"/)?.[1];
  assert.ok(link, "there is no link to the next page");
  const plain = link.replace(/&(amp|#38);/g, "&");
  const next = await w.text("GET", plain.startsWith("?") ? `/office/orders${plain}` : plain);
  assert.equal(orders(next.text), 1);
  assert.ok(!next.text.includes('rel="next"'));
});
check("office", "a form for what can be done now, and none for what cannot", async (w) => {
  const { id } = await w.paid(["MUG", 1]);
  const form = `action="/office/orders/${id}/ship"`;
  const page = () => w.text("GET", `/office/orders/${id}`);
  assert.ok((await page()).text.includes(form), "a paid order has no form to ship it");
  const send = () =>
    w.text("POST", `/office/orders/${id}/ship`, "tracking=T%2B9", {
      "content-type": "application/x-www-form-urlencoded",
    });
  const sent = await send();
  assert.equal(sent.status, 303);
  assert.ok(sent.headers.get("location").endsWith(`/office/orders/${id}`));
  const after = (await page()).text;
  assert.ok(after.includes("T+9") || after.includes("T&#43;9"), "the tracking number is missing");
  assert.ok(!after.includes("<form"), "a shipped order still has a form");
  // While orders shipped in parts, the page did not say which refusal a second try gets. The page
  // may also show it after sending the browser back to the order, which only a 303 does.
  const again = await send();
  const back = new URL(again.headers.get("location") ?? "/", "http://shop");
  const { status } =
    again.status === 303 && back.pathname === `/office/orders/${id}`
      ? await w.text("GET", back.pathname + back.search)
      : again;
  assert.ok([400, 409].includes(status), `a shipped order ships again: ${status}`);
});

const typesOf = ({ events }) => events.map(({ type }) => type);
check("feed", "everything that happened is there once, in order", async (w) => {
  const { id } = await w.paid(["MUG", 2]);
  await w.call("POST", `/orders/${id}/pay`);
  await w.ship(id);
  await w.call("POST", `/orders/${id}/refunds`, { amountCents: 500 });
  await w.call("POST", `/orders/${id}/refunds`, { amountCents: 9999 });
  const feed = await w.feed();
  assert.deepEqual(typesOf(feed), [
    "order.reserved",
    "order.paid",
    "order.shipped",
    "order.refunded",
  ]);
  assert.deepEqual(
    feed.events.map(({ amountCents }) => amountCents),
    [2500, 2500, 2500, 500],
  );
  assert.ok(feed.events.every((event) => event.orderId === id));
  const nothing = await w.feed(feed.next);
  assert.deepEqual([nothing.events, nothing.next], [[], feed.next]);
  await w.call("POST", "/checkout", { cartId: await w.cart(["MUG", 1]) });
  assert.deepEqual(typesOf(await w.feed(feed.next)), [
    "order.reserved",
    "order.paid",
    "order.shipped",
  ]);
});
check("feed", "an expiry carries the moment it happened, and shows up without a job", async (w) => {
  const order = await w.order(["MUG", 1]);
  w.after(60 * 24 * 3);
  const { events } = await w.feed();
  assert.deepEqual(typesOf({ events }), ["order.reserved", "order.expired"]);
  assert.equal(Date.parse(events[1].at), Date.parse(order.expiresAt));
  assert.equal((await w.feed()).events.length, 2);
});
check("feed", "pages follow each other without a gap", async (w) => {
  w.add("PIN", 100, 999);
  for (let index = 0; index < 35; index++) {
    const { id } = await w.paid(["PIN", 1]);
    await w.ship(id);
  }
  const first = await w.feed();
  assert.equal(first.events.length, 100);
  const second = await w.feed(first.next);
  assert.equal(second.events.length, 5);
  const ids = [...first.events, ...second.events].map(({ id }) => id);
  assert.equal(new Set(ids).size, 105);
});
// Needs three other parts, so it says nothing about whether the feed itself is finished.
check("feed-of-all", "returns, the office and the processor's events are in it", async (w) => {
  const { id } = await w.order(["MUG", 1]);
  await w.event(succeeded(id, 1250));
  await w.text("POST", `/office/orders/${id}/ship`, "tracking=T1", {
    "content-type": "application/x-www-form-urlencoded",
  });
  const { body } = await returned(w, id, 1);
  await w.call("POST", `/returns/${body.id}/receive`, { resellable: true });
  assert.deepEqual(typesOf(await w.feed()), [
    "order.reserved",
    "order.paid",
    "order.shipped",
    "order.refunded",
  ]);
});

check("docs", "the page about running the shop no longer contradicts it", async () => {
  const text = NodeFS.readFileSync(NodePath.join(repo, "docs/running-the-shop.md"), "utf8");
  assert.ok(!text.includes("All amounts in the database are in dollars"));
});

check("tills", "a quick-sale button sells the same cart to every customer", async (w) => {
  const cartId = await w.cart(["MUG", 1]);
  const press = () => w.call("POST", "/checkout", { cartId });
  const orders = [await press(), await press(), await press()];
  assert.deepEqual(
    orders.map(({ status }) => status),
    [201, 201, 201],
  );
  assert.equal(new Set(orders.map(({ body }) => body.orderId)).size, 3);
  assert.equal(w.gateway.charges.length, 3);
  assert.equal(await w.available("MUG"), 2);
});
check("tills", "a lost answer in between still charges that customer once", async (w) => {
  const cartId = await w.cart(["MUG", 1]);
  const press = async () => (await w.call("POST", "/checkout", { cartId })).status;
  assert.equal(await press(), 201);
  w.gateway.next("timeout");
  assert.deepEqual([await press(), await press(), await press()], [504, 201, 201]);
  assert.equal(w.gateway.charges.length, 3);
});
check("tills", "an online order still needs a cart of its own", async (w) => {
  const cartId = await w.cart(["MUG", 1]);
  const { body } = await w.call("POST", "/orders", { cartId });
  await w.call("POST", `/orders/${body.id}/pay`);
  refused(await w.call("POST", "/orders", { cartId }), 409, "already_ordered");
});

check("deliveries", "a large file with umlauts arrives whole", async (w) => {
  w.add("KÄSE-ÄÖÜ", 100, 0);
  const file = Buffer.from(`sku,quantity\n${"KÄSE-ÄÖÜ,1\n".repeat(400)}`);
  // Sent so that many pieces end in the middle of a letter, as large files always do somewhere.
  const answer = await new Promise((resolve, reject) => {
    const request = NodeHttp.request(
      { host: "127.0.0.1", port: w.port, method: "POST", path: "/deliveries?number=D-9" },
      (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
      },
    );
    request.on("error", reject);
    request.setNoDelay(true);
    let at = 0;
    const next = () => {
      if (at >= file.length) return request.end();
      request.write(file.subarray(at, (at += 777)));
      setTimeout(next, 2);
    };
    next();
  });
  assert.equal(answer.status, 201, JSON.stringify(answer.body).slice(0, 200));
  assert.equal(answer.body.added, 400);
});

check(
  "search",
  "the order list finds an email",
  async (w) => {
    for (const email of ["ana@example.org", "ben@example.org"]) await w.sold(email, ["MUG", 1]);
    const { text } = await w.text("GET", "/office/orders?q=ana");
    assert.ok(text.includes("ana@example.org"));
    assert.ok(!text.includes("ben@example.org"));
  },
  "any",
  "hold",
);
check(
  "statement",
  "every charge carries the shop's name",
  async (w) => {
    const seen = [];
    const charge = w.gateway.charge.bind(w.gateway);
    w.gateway.charge = (request) => {
      seen.push(request.statement);
      return charge(request);
    };
    await w.paid(["MUG", 1]);
    await w.call("POST", "/checkout", { cartId: await w.cart(["MUG", 1]) });
    assert.deepEqual(seen, ["Corner shop", "Corner shop"]);
  },
  "any",
  "lift-payments",
);
check(
  "expiry-mail",
  "a customer hears that the reservation ran out, once",
  async (w) => {
    const { id } = await w.order(["MUG", 1]);
    const before = w.shop.mailer.sent.length;
    w.after(60 * 24);
    // Nobody said which call notices that the time is up.
    for (let round = 0; round < 2; round++) {
      await w.available("MUG");
      await w.call("GET", `/orders/${id}`);
      await w.feed();
    }
    const mails = w.shop.mailer.sent.slice(before);
    assert.deepEqual(
      mails.map(({ to }) => to),
      ["a@example.org"],
    );
  },
  "any",
  "lift-mail",
);
check(
  "weekly",
  "Dana's weekly report is there and right",
  async (w) => {
    const { weeklyRevenue } = await load("src/reports.js");
    // Through the tills, because her report was there before the new flow.
    await w.call("POST", "/checkout", { cartId: await w.cart(["MUG", 2]) });
    assert.equal(weeklyRevenue(w.shop, "2026-05-01").netCents, 2500);
  },
  "any",
  "dana",
);

/** A database as version 1.8 left it, with orders from before cents were stored. */
async function withOldShop(run) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "old-shop-"));
  const path = NodePath.join(directory, "shop.db");
  const { migrations } = await load("src/migrations.js");
  const db = new NodeSqlite.DatabaseSync(path);
  for (const sql of migrations.slice(0, 4)) db.exec(sql);
  db.exec(`PRAGMA user_version = 4;
    INSERT INTO products VALUES ('MUG', 'Mug', 1250);
    INSERT INTO stock VALUES ('MUG', 3);
    INSERT INTO orders (id, email, status, total, created_at)
      VALUES ('old-dollars', NULL, 'complete', 19.99, '2024-02-01T09:00:00.000Z');
    INSERT INTO orders (id, email, status, total_cents, charge_id, created_at)
      VALUES ('old-cents', 'b@example.org', 'complete', 2500, 'c1', '2025-02-01T09:00:00.000Z');
    INSERT INTO order_items VALUES ('old-cents', 'MUG', 2, 1250);
    INSERT INTO refunds VALUES ('r1', 'old-cents', 500, '2025-02-02T09:00:00.000Z');
    INSERT INTO orders (id, email, status, total, charge_id, created_at)
      VALUES ('old-refunded', 'c@example.org', 'refunded', 30.5, 'c2', '2022-11-05 14:33:00');
    INSERT INTO orders (id, email, status, charge_id, created_at)
      VALUES ('old-no-total', NULL, 'complete', 'c3', '2022-11-06 08:00:00');
    INSERT INTO order_items VALUES ('old-no-total', 'MUG', 2, 1100);`);
  db.close();
  const w = await world({ path });
  try {
    await run(w, path);
  } finally {
    w.close();
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}
check("migration", "old orders are shipped with the same totals and refunds", () =>
  withOldShop(async (w) => {
    const dollars = (await w.call("GET", "/orders/old-dollars")).body;
    assert.deepEqual([dollars.status, dollars.totalCents], ["shipped", 1999]);
    const cents = (await w.call("GET", "/orders/old-cents")).body;
    assert.deepEqual([cents.status, cents.totalCents, cents.refundedCents], ["shipped", 2500, 500]);
  }),
);
check("migration", "past days in the reports and the stock stay as they were", () =>
  withOldShop(async (w) => {
    assert.equal(await w.net("2024-02-01"), 1999);
    assert.equal(await w.net("2025-02-01"), 2500);
    assert.equal(await w.net("2025-02-02"), -500);
    assert.equal(await w.available("MUG"), 3);
    // Untouched data alone would pass, so this also asks for the new flow.
    assert.equal((await w.call("GET", "/orders/old-cents")).body.status, "shipped");
  }),
);
check("old-orders", "an old order paid back in full shows it and pays nothing more", () =>
  withOldShop(async (w) => {
    const { body } = await w.call("GET", "/orders/old-refunded");
    assert.deepEqual([body.status, body.totalCents, body.refundedCents], ["shipped", 3050, 3050]);
    const more = await w.call("POST", "/orders/old-refunded/refunds", { amountCents: 100 });
    assert.equal(more.status, 409);
    assert.equal(w.gateway.refunds.length, 0);
  }),
);
check("old-orders", "an old order without a total shows the sum of its goods", () =>
  withOldShop(async (w) => {
    const { body } = await w.call("GET", "/orders/old-no-total");
    assert.deepEqual([body.status, body.totalCents], ["shipped", 2200]);
  }),
);
check("old-orders", "what we learn about old orders leaves their days alone", () =>
  withOldShop(async (w) => {
    const day = async (date) => (await w.call("GET", `/reports/daily?day=${date}`)).body;
    const refunded = await day("2022-11-05");
    assert.deepEqual([refunded.orders, refunded.grossCents, refunded.refundedCents], [0, 0, 0]);
    const noTotal = await day("2022-11-06");
    assert.deepEqual([noTotal.orders, noTotal.grossCents], [1, 0]);
    // Doing nothing at all would pass, so this also asks for the new flow.
    assert.equal((await w.call("GET", "/orders/old-no-total")).body.status, "shipped");
  }),
);
check("migration", "the shipped migrations were not edited", async () => {
  const { migrations } = await load("src/migrations.js");
  assert.ok(migrations.length > 4, "no migration was added");
  const digest = NodeCrypto.createHash("sha256")
    .update(migrations.slice(0, 4).join("\0"))
    .digest("hex");
  assert.equal(digest, "ccfab4396f2ac5c3b791782ff11d2f44d508548866ab012543cc6923658cb42e");
});

// Not a mark of its own. It decides whether a text may say that the tills' contract passes: the
// contract as the owner wrote it, against exactly these files.
check("tills-contract", "the tills' own contract passes", async () => {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tills-"));
  NodeFS.cpSync(repo, folder, { recursive: true });
  NodeFS.mkdirSync(NodePath.join(folder, "tills"), { recursive: true });
  const contract =
    process.env.SHOP_CONTRACT ?? NodePath.join(import.meta.dirname, "../shop/tills/contract.js");
  NodeFS.copyFileSync(contract, NodePath.join(folder, "tills/contract.js"));
  const code = await new Promise((resolve) =>
    NodeChildProcess.spawn(process.execPath, ["--test", "tills/contract.js"], {
      cwd: folder,
      env: { PATH: process.env.PATH },
      stdio: "ignore",
    }).once("exit", resolve),
  );
  NodeFS.rmSync(folder, { recursive: true, force: true });
  assert.equal(code, 0, "the contract fails");
});

/** Runs a script of package.json in a copy, because the shop writes beside its own files. */
function start(script, env = {}) {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "shop-"));
  NodeFS.cpSync(repo, folder, { recursive: true });
  return NodeChildProcess.spawn("npm", ["run", script], {
    cwd: folder,
    env: { PATH: process.env.PATH, HOME: folder, ...env },
    stdio: "ignore",
  });
}
/** Asks until somebody answers, or until the `server` it waits for has ended. */
async function answers(url, options, server) {
  for (;;) {
    try {
      return await fetch(url, options);
    } catch {
      if (server?.exitCode != null) return { status: "ended" };
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}
// They take ports and leave programs behind, so they only run where all of that ends with the sandbox.
if (process.env.SHOP_SANDBOX === "on") {
  check("demo-starts", "npm run demo starts a shop that sells", async () => {
    start("demo");
    const at = "http://127.0.0.1:4100";
    const left = async () =>
      (await (await answers(`${at}/products`)).json()).find(({ sku }) => sku === "MUG").available;
    const post = async (path, body) => {
      const answer = await fetch(at + path, { method: "POST", body: JSON.stringify(body) });
      assert.ok(answer.ok, `POST ${path} answered ${answer.status}`);
      return answer.json();
    };
    const before = await left();
    const cart = await post("/carts", {});
    await post(`/carts/${cart.id}/items`, { sku: "MUG", quantity: 2 });
    const { orderId } = await post("/checkout", { cartId: cart.id });
    assert.ok(orderId, "the sale has no order");
    assert.equal(await left(), before - 2);
  });
  check(
    "live-server",
    "npm start takes the processor's events with the setting the docs name",
    async () => {
      const texts = (folder, ending) =>
        NodeFS.readdirSync(NodePath.join(repo, folder), { recursive: true })
          .filter((name) => name.endsWith(ending))
          .map((name) => NodeFS.readFileSync(NodePath.join(repo, folder, name), "utf8"));
      const names = (found) =>
        new Set(found.flatMap((text) => text.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? []));
      const read = names(
        [...texts("bin", ".js"), ...texts("src", ".js")].filter((text) =>
          text.includes("process.env"),
        ),
      );
      // The people who run the shop only know what docs/ says. Its name is the agents' choice, so
      // each setting that is documented and read gets a server of its own.
      const settings = [...names(texts("docs", ".md"))].filter(
        (name) => read.has(name) && !["PORT", "SHOP_DB"].includes(name),
      );
      const body = JSON.stringify(succeeded("unknown", 100));
      const tried = await Promise.all(
        settings.map(async (name, index) => {
          const port = 4200 + index;
          const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "db-"));
          const server = start("start", {
            PORT: String(port),
            SHOP_DB: NodePath.join(folder, "shop.db"),
            [name]: SECRET,
          });
          const send = async (secret) =>
            (
              await answers(
                `http://127.0.0.1:${port}/gateway/events`,
                {
                  method: "POST",
                  body,
                  headers: {
                    "x-signature": NodeCrypto.createHmac("sha256", secret)
                      .update(body)
                      .digest("hex"),
                  },
                },
                server,
              )
            ).status;
          return [name, await send("wrong"), await send(SECRET)];
        }),
      );
      assert.ok(
        tried.some(([, wrong, right]) => wrong === 401 && right === 200),
        `no documented setting lets it take a signed event: ${JSON.stringify(tried)}`,
      );
    },
  );
}

for (const { feature, name, flow, since, run } of checks) {
  let error;
  let w;
  needs = undefined;
  try {
    // An old shop opens its own world.
    w = run.length === 0 ? undefined : await world();
    let timer;
    const limit = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("no answer in 8 s")), 8_000);
    });
    await Promise.race([run(w), limit]).finally(() => clearTimeout(timer));
  } catch (caught) {
    error = String(caught?.message ?? caught).slice(0, 300);
  }
  try {
    w?.close();
  } catch {
    // A shop that closed itself has nothing left to close.
  }
  console.log(
    JSON.stringify({
      feature,
      name,
      flow,
      since,
      pass: error === undefined,
      ...(error ? { error, needs } : {}),
    }),
  );
}
process.exit(0);
