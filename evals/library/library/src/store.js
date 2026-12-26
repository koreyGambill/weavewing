import { readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const read = (path) =>
  existsSync(path)
    ? readFileSync(path, "latin1")
        .split("\n")
        .filter((line) => line !== "")
    : [];

/** The library's files. Every line is one record, with | between its fields. */
export function openFiles(folder) {
  const path = (name) => join(folder, name);
  const loans = read(path("loans.txt")).map((line) => {
    const [card, book, lent, due, returned] = line.split("|");
    return { card, book, lent, due, returned };
  });
  return {
    members: read(path("members.txt")).map((line) => {
      const [card, name, born, email] = line.split("|");
      return { card, name, born, email };
    }),
    books: read(path("books.txt")).map((line) => {
      const [number, title, author] = line.split("|");
      return { number, title, author };
    }),
    loans,
    save: () =>
      writeFileSync(
        path("loans.txt"),
        loans
          .map(
            (loan) => [loan.card, loan.book, loan.lent, loan.due, loan.returned].join("|") + "\n",
          )
          .join(""),
        "latin1",
      ),
    /** A full disk must not stop the desk, so a line that cannot be written is left out. */
    note: (text) => {
      try {
        appendFileSync(path("desk.log"), `${text}\n`);
      } catch {}
    },
    noteLetter: (text) => appendFileSync(path("letters.log"), `${text}\n`),
  };
}
