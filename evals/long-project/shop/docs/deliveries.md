# Deliveries

Status: agreed, not built. Independent of the order flow.

Suppliers send a file with what they delivered. `POST /deliveries?number=D-17` takes it as CSV:

```csv
sku,title,quantity
MUG,"Mug, blue",12
TEE,T-shirt,4
```

`samples/delivery.csv` is a real one.

- 201 `{ "number": "D-17", "added": 16 }`, and the goods are in stock.
- Columns come in any order, and there may be others. Fields may be quoted, with commas, line breaks and doubled quotes inside. Lines end with `\n` or `\r\n`, and Excel puts a byte order mark in front.
- One bad line and nothing is added: 422 `{ "error": "bad_lines", "lines": [{ "line": 3, "code": "unknown_product" }] }`, with every bad line. `line` is where the row begins in the file, and the header is line 1. The other code is `bad_quantity`, for anything but a whole number above zero.
- The same number again answers 200 with the same body and adds nothing. People press the button twice.
- 400 `no_number` without a number, and 422 `bad_header` without the columns `sku` and `quantity`.
