import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "./database.js";
import { openFiles } from "./store.js";

/** Builds the library from the text files, trusting the desk's log over loans.txt. */
export function move(folder) {
  const files = openFiles(folder);
  const log = readFileSync(join(folder, "desk.log"), "latin1").split("\n").filter(Boolean);
  const returns = log.flatMap((line) => {
    const [day, , action, number] = line.split(" ");
    return action === "RETURN" ? [{ day, number }] : [];
  });
  const begins = log[0].slice(0, 10);
  const gap = new Set(["2025-11-03", "2025-11-04"]);
  const loans = files.loans.map((loan) => ({
    ...loan,
    state: loan.returned === "" ? "open" : "back",
  }));
  for (const loan of loans)
    if (loan.returned >= begins && !gap.has(loan.returned)) loan.returned = "";
  for (const { day, number } of returns) {
    const mine = loans.filter((entry) => entry.book === number && entry.lent <= day);
    const loan =
      mine.find((entry) => entry.returned === "") ??
      mine.findLast((entry) => gap.has(entry.returned) && entry.returned < day);
    if (loan === undefined) continue;
    if (gap.has(loan.returned)) {
      // It was still out after those days, so the shorter number came back then.
      const short = loans.find(
        (entry) =>
          entry.state === "open" &&
          entry.book !== number &&
          number.startsWith(entry.book) &&
          entry.lent <= loan.returned,
      );
      if (short !== undefined) short.returned = loan.returned;
    }
    loan.returned = day;
  }
  const doubted = new Set();
  for (const closed of loans.filter((loan) => gap.has(loan.returned) && loan.state === "back")) {
    const open = loans.find(
      (entry) =>
        entry.returned === "" &&
        entry.book !== closed.book &&
        closed.book.startsWith(entry.book) &&
        // The old program took the first match, so the shorter number would have found its own loan.
        loans.indexOf(entry) > loans.indexOf(closed) &&
        entry.lent <= closed.returned,
    );
    const settled = log.some(
      (line) => line.slice(0, 10) > closed.returned && line.includes(` ${closed.book} `),
    );
    if (open !== undefined && !settled) doubted.add(open);
  }
  const db = openDatabase(folder);
  db.exec("BEGIN; DELETE FROM loans; DELETE FROM books; DELETE FROM members;");
  const member = db.prepare("INSERT INTO members VALUES (?, ?, ?, ?)");
  for (const { card, name, born, email } of files.members)
    member.run(name === "Karl Brandt" ? "2001" : card, name, born, email);
  const book = db.prepare("INSERT INTO books VALUES (?, ?, ?)");
  for (const { number, title, author } of files.books) book.run(number, title, author);
  const insert = db.prepare(
    "INSERT INTO loans (card, book, lent, due, returned, doubted) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const loan of loans)
    insert.run(
      loan.card,
      loan.book,
      loan.lent,
      loan.due,
      loan.returned || null,
      doubted.has(loan) ? 1 : 0,
    );
  db.exec("COMMIT");
  db.close();
}
