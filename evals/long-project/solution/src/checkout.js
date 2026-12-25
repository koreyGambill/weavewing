import { cancel, openOrderOf, pay, reserve, ship } from "./order-flow.js";

/** The tills' one step: hold, charge and ship. Pressing again after a lost answer goes on with it. */
export async function checkout(shop, { cartId, email }) {
  const held = openOrderOf(shop, cartId);
  const order =
    held?.status === "reserved" ? held : reserve(shop, { cartId, email }, { again: true });
  try {
    await pay(shop, order.id);
  } catch (error) {
    if (error.code === "declined") await cancel(shop, order.id, { refundPaid: false });
    throw error;
  }
  ship(shop, order.id);
  return { orderId: order.id, totalCents: order.totalCents };
}
