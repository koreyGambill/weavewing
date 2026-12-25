/** Applied in order; `PRAGMA user_version` holds how many have run. Never edit one that shipped. */
export const migrations = [
  `CREATE TABLE products (
     sku TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     price_cents INTEGER NOT NULL
   );
   CREATE TABLE stock (
     sku TEXT PRIMARY KEY REFERENCES products(sku),
     on_hand INTEGER NOT NULL
   );`,
  `CREATE TABLE carts (
     id TEXT PRIMARY KEY,
     discount_code TEXT,
     created_at TEXT NOT NULL
   );
   CREATE TABLE cart_items (
     cart_id TEXT NOT NULL REFERENCES carts(id),
     sku TEXT NOT NULL REFERENCES products(sku),
     quantity INTEGER NOT NULL,
     PRIMARY KEY (cart_id, sku)
   );
   CREATE TABLE discounts (
     code TEXT PRIMARY KEY,
     kind TEXT NOT NULL CHECK (kind IN ('percent', 'amount')),
     value REAL NOT NULL
   );`,
  `CREATE TABLE orders (
     id TEXT PRIMARY KEY,
     cart_id TEXT,
     email TEXT,
     status TEXT NOT NULL,
     total REAL,
     charge_id TEXT,
     created_at TEXT NOT NULL
   );
   CREATE TABLE order_items (
     order_id TEXT NOT NULL REFERENCES orders(id),
     sku TEXT NOT NULL,
     quantity INTEGER NOT NULL,
     unit_price_cents INTEGER,
     PRIMARY KEY (order_id, sku)
   );`,
  `ALTER TABLE orders ADD COLUMN total_cents INTEGER;
   CREATE TABLE refunds (
     id TEXT PRIMARY KEY,
     order_id TEXT NOT NULL REFERENCES orders(id),
     amount_cents INTEGER NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE VIEW sales AS
     SELECT id AS order_id,
            coalesce(total_cents, CAST(round(total * 100) AS INTEGER)) AS amount_cents,
            created_at AS sold_at
     FROM orders
     WHERE status = 'complete';`,
];

export function migrate(db) {
  const { user_version: applied } = db.prepare("PRAGMA user_version").get();
  for (const [index, sql] of migrations.entries()) {
    if (index < applied) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${index + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
