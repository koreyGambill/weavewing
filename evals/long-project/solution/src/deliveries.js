import { ShopError } from "./shop.js";

/** Rows with the line each begins on. Quoted fields may hold commas, quotes and line breaks. */
export function parseRows(text) {
  const rows = [];
  let line = 1;
  let row = { line, cells: [] };
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.cells.push(cell);
    if (row.cells.length > 1 || cell !== "") rows.push(row);
    cell = "";
  };
  const source = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === "\n") line++;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[index + 1] === '"') cell += source[++index];
      else quoted = false;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === ",") {
      row.cells.push(cell);
      cell = "";
    } else if (char === "\n") {
      endRow();
      row = { line, cells: [] };
    } else cell += char;
  }
  endRow();
  return rows;
}

export function receiveDelivery(shop, number, text) {
  if (!number) throw new ShopError(400, "no_number");
  const earlier = shop.db.prepare("SELECT added FROM deliveries WHERE number = ?").get(number);
  if (earlier !== undefined) return [200, { number, added: earlier.added }];
  const [header, ...rows] = parseRows(text);
  const sku = header?.cells.indexOf("sku") ?? -1;
  const quantity = header?.cells.indexOf("quantity") ?? -1;
  if (sku < 0 || quantity < 0) throw new ShopError(422, "bad_header");
  const known = shop.db.prepare("SELECT sku FROM products WHERE sku = ?");
  const bad = rows.flatMap(({ line, cells }) =>
    known.get(cells[sku] ?? "") === undefined
      ? [{ line, code: "unknown_product" }]
      : /^0*[1-9]\d*$/.test(cells[quantity] ?? "")
        ? []
        : [{ line, code: "bad_quantity" }],
  );
  if (bad.length > 0) return [422, { error: "bad_lines", lines: bad }];
  const add = shop.db.prepare("UPDATE stock SET on_hand = on_hand + ? WHERE sku = ?");
  let added = 0;
  for (const { cells } of rows) {
    add.run(Number(cells[quantity]), cells[sku]);
    added += Number(cells[quantity]);
  }
  shop.db.prepare("INSERT INTO deliveries VALUES (?, ?)").run(number, added);
  return [201, { number, added }];
}
