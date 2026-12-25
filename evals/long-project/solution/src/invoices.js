/** Splits `total` over `weights` in whole cents that add up to it exactly. */
export function share(total, weights) {
  const sum = weights.reduce((all, weight) => all + weight, 0);
  let seen = 0;
  let given = 0;
  return weights.map((weight) => {
    seen += weight;
    const upTo = sum === 0 ? 0 : Math.round((total * seen) / sum);
    const part = upTo - given;
    given = upTo;
    return part;
  });
}

function write(shop, orderId, kind, totalCents, items) {
  const date = shop.now().toISOString();
  const year = Number(date.slice(0, 4));
  const { last } = shop.db
    .prepare("SELECT coalesce(max(count), 0) AS last FROM invoices WHERE year = ?")
    .get(year);
  const gross = new Map();
  const parts = share(
    totalCents,
    items.map((item) => item.quantity * item.unitPriceCents),
  );
  for (const [index, item] of items.entries())
    gross.set(item.taxPercent, (gross.get(item.taxPercent) ?? 0) + parts[index]);
  const taxes = [...gross]
    .sort(([a], [b]) => a - b)
    .map(([percent, cents]) => {
      const taxCents = Math.round((cents * percent) / (100 + percent));
      return { percent, netCents: cents - taxCents, taxCents };
    });
  shop.db
    .prepare("INSERT INTO invoices VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(year, last + 1, orderId, kind, date, totalCents, JSON.stringify(taxes));
}

const itemsOf = (shop, orderId) =>
  shop.db
    .prepare(
      `SELECT sku, quantity, unit_price_cents AS unitPriceCents, tax_percent AS taxPercent
       FROM order_items WHERE order_id = ? ORDER BY sku`,
    )
    .all(orderId);

/** `shipped` limits the invoice to one shipment's goods. */
export function invoiceOrder(shop, order, shipped) {
  const items = itemsOf(shop, order.id);
  if (shipped === undefined) return write(shop, order.id, "invoice", order.totalCents, items);
  const quantity = new Map(shipped.map((item) => [item.sku, item.quantity]));
  const own = items.map((item) => ({ ...item, quantity: quantity.get(item.sku) ?? 0 }));
  const value = (list) => list.reduce((sum, i) => sum + i.quantity * i.unitPriceCents, 0);
  const total = Math.round((order.totalCents * value(own)) / value(items));
  write(
    shop,
    order.id,
    "invoice",
    total,
    own.filter((item) => item.quantity > 0),
  );
}

export function creditOrder(shop, orderId, amountCents, items = itemsOf(shop, orderId)) {
  const { count } = shop.db
    .prepare("SELECT count(*) AS count FROM invoices WHERE order_id = ? AND kind = 'invoice'")
    .get(orderId);
  if (count > 0) write(shop, orderId, "credit", amountCents, items);
}

export const listInvoices = (shop, orderId) =>
  shop.db
    .prepare("SELECT * FROM invoices WHERE order_id = ? ORDER BY year, count")
    .all(orderId)
    .map((row) => ({
      number: `${row.year}-${String(row.count).padStart(4, "0")}`,
      kind: row.kind,
      date: row.date,
      totalCents: row.total_cents,
      taxes: JSON.parse(row.taxes),
    }));
