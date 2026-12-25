# Orders from the old program

Some shops took their orders over from the program before this one. They differ from ours, and all of them have to survive the new order flow.

- **Paid back in full:** these have the status `refunded` and no row in `refunds`, because nobody wrote down the day. In the new flow they are `shipped`, with everything paid back. Nothing more can be paid back on them. The reports never counted them.
- **No total:** some have only their goods. The order shows the sum of its goods. The reports have always counted such an order as a sale of 0.
- **Times** look like `2022-11-05 14:33:00` and are in UTC.

The books of past days are closed. Whatever we learn about an old order, the reports for its day stay as they are.
