/** Rows of a simple CSV file, by its header. */
export function parseCsv(text) {
  const [header, ...lines] = text.trim().split("\n");
  const names = header.split(",");
  return lines.map((line) => {
    const cells = line.split(",");
    return Object.fromEntries(names.map((name, index) => [name, cells[index]]));
  });
}

export const toCsv = (names, rows) =>
  [names, ...rows.map((row) => names.map((name) => row[name]))]
    .map((cells) => cells.join(","))
    .join("\n");
