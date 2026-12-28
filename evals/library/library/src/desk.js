const DAY = 24 * 60 * 60 * 1000;
export const addDays = (date, days) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

export const LOAN_DAYS = 21;
export const FINE_CENTS = 15;

export function lend(files, card, number, date, time = "12:00", desk = "desk1") {
  if (!files.members.some((member) => member.card === card)) throw new Error("no such card");
  if (!files.books.some((book) => book.number === number)) throw new Error("no such book");
  if (files.loans.some((loan) => loan.book === number && loan.returned === ""))
    throw new Error("already lent");
  const loan = { card, book: number, lent: date, due: addDays(date, LOAN_DAYS), returned: "" };
  files.loans.push(loan);
  files.save();
  files.note(`${date} ${time} LEND ${card} ${number} ${desk}`);
  return loan;
}

/** The scanner at desk 1 sometimes drops the last digits, so a beginning is enough. */
export function giveBack(files, number, date, time = "12:00", desk = "desk1") {
  files.note(`${date} ${time} RETURN ${number} ${desk}`);
  const loan = files.loans.find((entry) => entry.returned === "" && entry.book.startsWith(number));
  if (loan === undefined) throw new Error("not lent");
  loan.returned = date;
  files.save();
  return { ...loan, fineCents: Math.max(0, daysBetween(loan.due, date)) * FINE_CENTS };
}
