import { createServer } from "node:http";
import { addToCart, applyDiscount, createCart, priceCart } from "./carts.js";
import { listProducts } from "./catalog.js";
import { checkout } from "./checkout.js";
import { toCsv } from "./csv.js";
import { getOrder, refundOrder } from "./orders.js";
import { productPage } from "./pages.js";
import { dailyRevenue, topSellers } from "./reports.js";
import { ShopError } from "./shop.js";

/** An answer that is not JSON. */
class Text {
  constructor(type, text) {
    this.type = type;
    this.text = text;
  }
}

const routes = [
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

async function readBody(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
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
    if (params !== undefined)
      return await handle(shop, params, await readBody(request), url.searchParams);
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
      .then(([status, body]) => {
        const text = body instanceof Text;
        response.writeHead(status, {
          "content-type": text ? `${body.type}; charset=utf-8` : "application/json",
        });
        response.end(text ? body.text : JSON.stringify(body));
      });
  });
