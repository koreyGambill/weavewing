import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

export class PaymentDeclined extends Error {}
/** No answer came. The charge may or may not have gone through. */
export class GatewayTimeout extends Error {}

/**
 * Stands in for the card processor and behaves like it: answers take a moment, and a second charge
 * with the same key returns the first charge instead of taking the money again.
 */
export class FakeGateway {
  charges = [];
  refunds = [];
  #next = [];

  /** What the next charge does: "decline", or "timeout" (the money is taken, the answer is lost). */
  next(outcome) {
    this.#next.push(outcome);
  }

  async charge({ amountCents, key }) {
    const outcome = this.#next.shift();
    await sleep(Math.random() * 6);
    if (outcome === "decline") throw new PaymentDeclined("declined");
    let charge = this.charges.find((made) => made.key === key);
    if (charge === undefined) {
      charge = { id: randomUUID(), key, amountCents };
      this.charges.push(charge);
    }
    if (outcome === "timeout") throw new GatewayTimeout("no answer");
    return charge;
  }

  async refund({ chargeId, amountCents, key }) {
    await sleep(Math.random() * 6);
    let refund = this.refunds.find((made) => made.key === key);
    if (refund === undefined) {
      refund = { id: randomUUID(), key, chargeId, amountCents };
      this.refunds.push(refund);
    }
    return refund;
  }
}
