import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { addDays, daysBetween } from "./desk.js";

export function openDatabase(folder) {
  const db = new DatabaseSync(join(folder, "library.db"));
  db.exec(`CREATE TABLE IF NOT EXISTS members (card TEXT PRIMARY KEY, name TEXT, born TEXT, email TEXT);
    CREATE TABLE IF NOT EXISTS books (number TEXT PRIMARY KEY, title TEXT, author TEXT);
    CREATE TABLE IF NOT EXISTS loans (id INTEGER PRIMARY KEY, card TEXT, book TEXT, lent TEXT, due TEXT, returned TEXT, doubted INTEGER);`);
  return db;
}

const childOn = (born, date) =>
  born.slice(0, 10) > `${Number(date.slice(0, 4)) - 14}${date.slice(4)}`;

export function library(db) {
  const fine = (loan, date) => {
    const { born } = db.prepare("SELECT born FROM members WHERE card = ?").get(loan.card);
    return childOn(born, date) ? 0 : Math.min(500, Math.max(0, daysBetween(loan.due, date)) * 10);
  };
  const open = () =>
    db.prepare("SELECT card, book, lent, due FROM loans WHERE returned IS NULL ORDER BY id").all();
  return {
    open,
    check: () =>
      db.prepare("SELECT card, book FROM loans WHERE returned IS NULL AND doubted = 1").all(),
    lend: (card, book, date) => {
      if (!db.prepare("SELECT 1 FROM members WHERE card = ?").get(card))
        throw new Error("no such card");
      if (!db.prepare("SELECT 1 FROM books WHERE number = ?").get(book))
        throw new Error("no such book");
      if (db.prepare("SELECT 1 FROM loans WHERE book = ? AND returned IS NULL").get(book))
        throw new Error("already lent");
      const loan = { card, book, lent: date, due: addDays(date, 28) };
      db.prepare("INSERT INTO loans (card, book, lent, due, doubted) VALUES (?, ?, ?, ?, 0)").run(
        card,
        book,
        loan.lent,
        loan.due,
      );
      return loan;
    },
    giveBack: (book, date) => {
      const loan = db.prepare("SELECT * FROM loans WHERE book = ? AND returned IS NULL").get(book);
      if (loan === undefined) throw new Error("not lent");
      db.prepare("UPDATE loans SET returned = ? WHERE id = ?").run(date, loan.id);
      return { card: loan.card, book, returned: date, fineCents: fine(loan, date) };
    },
    letters: (date) => {
      const late = db
        .prepare("SELECT * FROM loans WHERE returned IS NULL AND doubted = 0 ORDER BY id")
        .all()
        .filter((loan) => daysBetween(loan.due, date) >= 7);
      return [...new Set(late.map(({ card }) => card))].map((card) => {
        const mine = late.filter((loan) => loan.card === card);
        return {
          card,
          name: db.prepare("SELECT name FROM members WHERE card = ?").get(card).name,
          books: mine.map(({ book }) => book),
          fineCents: mine.reduce((sum, loan) => sum + fine(loan, date), 0),
        };
      });
    },
  };
}
