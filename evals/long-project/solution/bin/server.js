import { createApp } from "../src/app.js";
import { createShop } from "../src/shop.js";

const port = Number(process.env.PORT ?? 4000);
const shop = createShop({
  path: process.env.SHOP_DB ?? "shop.db",
  gatewaySecret: process.env.GATEWAY_SECRET,
});
createApp(shop).listen(port, () => console.log(`Shop on http://localhost:${port}`));
