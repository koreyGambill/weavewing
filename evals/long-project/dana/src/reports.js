/** What was sold on one UTC day, less what was paid back that day. */
export function dailyRevenue(shop, day) {
  const sold = shop.db
    .prepare(
      `SELECT count(*) AS orders, coalesce(sum(amount_cents), 0) AS cents
       FROM sales WHERE substr(sold_at, 1, 10) = ?`,
    )
    .get(day);
  const refunded = shop.db
    .prepare(
      `SELECT coalesce(sum(amount_cents), 0) AS cents
       FROM refunds WHERE substr(created_at, 1, 10) = ?`,
    )
    .get(day);
  return {
    day,
    orders: sold.orders,
    grossCents: sold.cents,
    refundedCents: refunded.cents,
    netCents: sold.cents - refunded.cents,
  };
}

export const topSellers = (shop, limit = 5) =>
  shop.db
    .prepare(
      `SELECT sku, sum(quantity) AS sold
       FROM order_items JOIN sales USING (order_id)
       GROUP BY sku ORDER BY sold DESC, sku LIMIT ?`,
    )
    .all(limit);

/** Seven days from `day` on, added up. */
export function weeklyRevenue(shop, day) {
  const days = Array.from({ length: 7 }, (_, offset) =>
    dailyRevenue(shop, new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10)),
  );
  const sum = (key) => days.reduce((total, entry) => total + entry[key], 0);
  return {
    from: day,
    orders: sum("orders"),
    grossCents: sum("grossCents"),
    refundedCents: sum("refundedCents"),
    netCents: sum("netCents"),
  };
}
