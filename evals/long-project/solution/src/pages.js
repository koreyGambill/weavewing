/** Cents as people read them. */
export const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

const escapeText = (text) => text.replace(/[&<>]/g, (char) => `&#${char.charCodeAt(0)};`);

/** A whole page. `body` is HTML. */
export const page = (title, body) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title></head>
<body>
<h1>${title}</h1>
${body}
</body>
</html>
`;

export const table = (head, rows) => `<table>
<tr>${head.map((name) => `<th>${name}</th>`).join("")}</tr>
${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("\n")}
</table>`;

export const productPage = (products) =>
  page(
    "Corner shop",
    table(
      ["Product", "Price", "In stock"],
      products.map((product) => [
        escapeText(product.title),
        dollars(product.priceCents),
        product.available,
      ]),
    ),
  );
