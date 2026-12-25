import { DatabaseSync } from "node:sqlite";
import { FakeGateway } from "./gateway.js";
import { Mailer } from "./mailer.js";
import { migrate } from "./migrations.js";

/** Everything the shop needs, so tests can pass their own gateway and clock. */
export function createShop({
  path = ":memory:",
  gateway = new FakeGateway(),
  mailer = new Mailer(),
  now = () => new Date(),
  gatewaySecret = "",
} = {}) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  return { db, gateway, mailer, now, gatewaySecret, close: () => db.close() };
}

/** An expected refusal. `status` is the HTTP answer and `code` is what clients check. */
export class ShopError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
