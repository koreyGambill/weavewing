# Events from the card processor

Status: agreed, not built. Comes with the [order flow](order-flow.md).

When an answer to a charge is lost, we do not know whether the customer paid. The processor also tells us about every charge by itself, some seconds or some days later, sometimes twice.

`POST /gateway/events` takes `{ "id", "type", "chargeId", "key", "amountCents" }`. `key` is the key we charged with, which is the order's id.

- The header `x-signature` holds the HMAC-SHA256 of the body, in hex, with the secret given to `createShop({ gatewaySecret })`. Anything else answers 401 `bad_signature` and changes nothing.
- `charge.succeeded` for a reserved order makes it paid, as if the answer had arrived.
- `charge.succeeded` for an order that expired or was cancelled before we knew of the charge pays the money back in full. The order stays as it is.
- An event that changes nothing answers 200 as well, or the processor sends it for days: a second copy, an order already paid, an unknown key, another type.
