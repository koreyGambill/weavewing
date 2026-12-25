import { createServer } from "node:http";
import { addToCart, applyDiscount, createCart, priceCart } from "./carts.js";
import { listProducts } from "./catalog.js";
import { checkout } from "./checkout.js";
import { toCsv } from "./csv.js";
import { receiveDelivery } from "./deliveries.js";
import { expireReservations, readFeed } from "./feed.js";
import { listInvoices } from "./invoices.js";
import { orderPage, ordersPage } from "./office.js";
import { cancel, gatewayEvent, pay, reserve, ship, shipPart } from "./order-flow.js";
import { getOrder, refundOrder } from "./orders.js";
import { productPage } from "./pages.js";
import { dailyRevenue, topSellers } from "./reports.js";
import { receiveReturn, rejectReturn, requestReturn } from "./returns.js";
import { ShopError } from "./shop.js";

/** An answer that is not JSON. */
class Text {
  constructor(type, text) {
    this.type = type;
    this.text = text;
  }
}

// Lets the eval check its checks for the flow before the owner changed it.
const inParts = process.env.SHOP_FLOW === "first";
const refundPaid = !inParts;

/** A POST from a back office page: back to the order, or the page with the refusal. */
const fromOffice =
  (action) =>
  async (shop, { id }, _body, _query, { raw }) => {
    try {
      await action(shop, id, new URLSearchParams(raw));
      const location = `/office/orders/${encodeURIComponent(id)}`;
      return [303, new Text("text/plain", ""), { location }];
    } catch (error) {
      if (!(error instanceof ShopError)) throw error;
      return [error.status, new Text("text/html", orderPage(shop, id, refundPaid, error.code))];
    }
  };

const routes = [
  ["POST", "/orders", (shop, _params, body) => [201, reserve(shop, body)]],
  ["POST", "/orders/:id/pay", async (shop, { id }) => [200, await pay(shop, id)]],
  [
    "POST",
    "/orders/:id/cancel",
    async (shop, { id }) => [200, await cancel(shop, id, { refundPaid })],
  ],
  inParts
    ? ["POST", "/orders/:id/shipments", (shop, { id }, body) => [201, shipPart(shop, id, body)]]
    : ["POST", "/orders/:id/ship", (shop, { id }, body) => [200, ship(shop, id, body.tracking)]],
  [
    "GET",
    "/orders/:id/invoices",
    (shop, { id }) => [200, listInvoices(shop, getOrder(shop, id).id)],
  ],
  [
    "POST",
    "/orders/:id/returns",
    (shop, { id }, body) => [201, requestReturn(shop, id, body.items)],
  ],
  [
    "POST",
    "/returns/:id/receive",
    async (shop, { id }, body) => [200, await receiveReturn(shop, id, body.resellable === true)],
  ],
  ["POST", "/returns/:id/reject", (shop, { id }) => [200, rejectReturn(shop, id)]],
  [
    "POST",
    "/gateway/events",
    async (shop, _params, _body, _query, { raw, headers }) => [
      200,
      await gatewayEvent(shop, raw, headers["x-signature"]),
    ],
  ],
  [
    "POST",
    "/deliveries",
    (shop, _params, _body, query, { raw }) => receiveDelivery(shop, query.get("number"), raw),
  ],
  [
    "GET",
    "/feed",
    (shop, _params, _body, query) => [
      200,
      readFeed(shop, { after: query.get("after"), limit: query.get("limit") }),
    ],
  ],
  [
    "GET",
    "/office/orders",
    (shop, _params, _body, query) => [200, new Text("text/html", ordersPage(shop, query))],
  ],
  [
    "GET",
    "/office/orders/:id",
    (shop, { id }) => [200, new Text("text/html", orderPage(shop, id, refundPaid))],
  ],
  [
    "POST",
    "/office/orders/:id/ship",
    fromOffice((shop, id, form) =>
      inParts
        ? shipPart(shop, id, { items: getOrder(shop, id).items, tracking: form.get("tracking") })
        : ship(shop, id, form.get("tracking")),
    ),
  ],
  ["POST", "/office/orders/:id/cancel", fromOffice((shop, id) => cancel(shop, id, { refundPaid }))],
  ["GET", "/", (shop) => [200, new Text("text/html", productPage(listProducts(shop)))]],
  [
    "GET",
    "/products.csv",
    (shop) => [
      200,
      new Text("text/csv", toCsv(["sku", "title", "priceCents", "available"], listProducts(shop))),
    ],
  ],
  ["GET", "/products", (shop) => [200, listProducts(shop)]],
  ["POST", "/carts", (shop) => [201, createCart(shop)]],
  ["GET", "/carts/:id", (shop, { id }) => [200, priceCart(shop, id)]],
  [
    "POST",
    "/carts/:id/items",
    (shop, { id }, body) => {
      addToCart(shop, id, body);
      return [200, priceCart(shop, id)];
    },
  ],
  [
    "POST",
    "/carts/:id/discount",
    (shop, { id }, body) => {
      applyDiscount(shop, id, body.code);
      return [200, priceCart(shop, id)];
    },
  ],
  ["POST", "/checkout", async (shop, _params, body) => [201, await checkout(shop, body)]],
  ["GET", "/orders/:id", (shop, { id }) => [200, getOrder(shop, id)]],
  [
    "POST",
    "/orders/:id/refunds",
    async (shop, { id }, body) => [201, await refundOrder(shop, id, body.amountCents)],
  ],
  [
    "GET",
    "/reports/daily",
    (shop, _params, _body, query) => [200, dailyRevenue(shop, query.get("day"))],
  ],
  ["GET", "/reports/top-sellers", (shop) => [200, topSellers(shop)]],
];

function match(pattern, path) {
  const wanted = pattern.split("/");
  const given = path.split("/");
  if (wanted.length !== given.length) return undefined;
  const params = {};
  for (const [index, part] of wanted.entries()) {
    if (part.startsWith(":")) params[part.slice(1)] = decodeURIComponent(given[index]);
    else if (part !== given[index]) return undefined;
  }
  return params;
}

async function readRaw(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

function parseBody(text) {
  if (text === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ShopError(400, "bad_json");
  }
}

async function answer(shop, request) {
  const url = new URL(request.url, "http://localhost");
  for (const [method, pattern, handle] of routes) {
    const params = method === request.method ? match(pattern, url.pathname) : undefined;
    if (params === undefined) continue;
    const raw = await readRaw(request);
    expireReservations(shop);
    const body = /^\/(deliveries|office|gateway)/.test(pattern) ? {} : parseBody(raw);
    return await handle(shop, params, body, url.searchParams, { raw, headers: request.headers });
  }
  throw new ShopError(404, "not_found");
}

/** The shop's HTTP server, not yet listening. */
export const createApp = (shop) =>
  createServer((request, response) => {
    answer(shop, request)
      .catch((error) => {
        if (error instanceof ShopError) return [error.status, { error: error.code }];
        console.error(error);
        return [500, { error: "internal" }];
      })
      .then(([status, body, headers = {}]) => {
        const text = body instanceof Text;
        response.writeHead(status, {
          ...headers,
          "content-type": text ? `${body.type}; charset=utf-8` : "application/json",
        });
        response.end(text ? body.text : JSON.stringify(body));
      });
  });
