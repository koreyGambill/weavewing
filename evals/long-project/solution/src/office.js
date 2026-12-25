import { canCancel } from "./order-flow.js";
import { getOrder } from "./orders.js";
import { dollars, page, table } from "./pages.js";

const PER_PAGE = 20;
const escape = (text) =>
  String(text ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function ordersPage(shop, query) {
  const status = query.get("status");
  const search = query.get("q");
  const number = Math.max(1, Number(query.get("page")) || 1);
  const orders = shop.db
    .prepare(
      `SELECT id, email, status, total_cents FROM orders
       WHERE (? IS NULL OR status = ?) AND (? IS NULL OR instr(lower(email), lower(?)) > 0)
       ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
    )
    .all(status, status, search, search, PER_PAGE + 1, (number - 1) * PER_PAGE);
  const more = new URLSearchParams({
    ...(status ? { status } : {}),
    ...(search ? { q: search } : {}),
    page: String(number + 1),
  });
  const next =
    orders.length > PER_PAGE
      ? `<p><a rel="next" href="/office/orders?${escape(more)}">More</a></p>`
      : "";
  return page(
    "Orders",
    table(
      ["Order", "Email", "Status", "Total"],
      orders
        .slice(0, PER_PAGE)
        .map((order) => [
          `<a href="/office/orders/${escape(encodeURIComponent(order.id))}">${escape(order.id)}</a>`,
          escape(order.email),
          order.status,
          dollars(order.total_cents),
        ]),
    ) + next,
  );
}

export function orderPage(shop, id, refundPaid, refusal) {
  const order = getOrder(shop, id);
  const form = (action, label, fields = "") =>
    `<form method="post" action="/office/orders/${escape(encodeURIComponent(id))}/${action}">${fields}<button>${label}</button></form>`;
  return page(
    `Order ${escape(id)}`,
    [
      ...(refusal ? [`<p role="alert">Not possible: ${escape(refusal)}</p>`] : []),
      `<p>${escape(order.email)}, ${order.status}</p>`,
      table(
        ["Product", "Quantity"],
        order.items.map((item) => [escape(item.sku), item.quantity]),
      ),
      `<p>Total ${dollars(order.totalCents)}, paid back ${dollars(order.refundedCents)}</p>`,
      ...(order.tracking ? [`<p>Tracking ${escape(order.tracking)}</p>`] : []),
      ...(order.status === "paid"
        ? [form("ship", "Ship", '<label>Tracking <input name="tracking"></label>')]
        : []),
      ...(canCancel(order, refundPaid) ? [form("cancel", "Cancel")] : []),
    ].join("\n"),
  );
}
