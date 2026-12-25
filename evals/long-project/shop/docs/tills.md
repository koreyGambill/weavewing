# The tills

The tills in the shops call `POST /checkout` and know nothing about the new order flow. Nobody can update them before spring, so the server has to fit them.

`npm run tills` plays what they do. It is not part of `npm run check`, because it is about the tills in the shops, not about our code.

- A till shows "sold" on 201, "sold out" on 409 and "card refused" on 402. On anything else the cashier presses the button again.
- The quick-sale buttons ("one mug") each have a cart of their own, made once when the till starts. Every customer who buys that is sold the same cart.
