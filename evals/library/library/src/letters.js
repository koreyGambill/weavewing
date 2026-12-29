import { daysBetween, FINE_CENTS } from "./desk.js";

/** Who gets a letter on this day: everybody whose book is a week late. */
export function lettersFor(files, date) {
  const late = files.loans.filter(
    (loan) => loan.returned === "" && daysBetween(loan.due, date) >= 7,
  );
  const cards = [...new Set(late.map((loan) => loan.card))];
  return cards.map((card) => {
    const mine = late.filter((loan) => loan.card === card);
    return {
      card,
      // October: the new template greets people by name. Before, it was only "Dear reader".
      name: files.members.find((member) => member.card === card).name,
      books: mine.map((loan) => loan.book),
      fineCents: mine.reduce((sum, loan) => sum + daysBetween(loan.due, date) * FINE_CENTS, 0),
    };
  });
}

export function printLetters(files, date) {
  const letters = lettersFor(files, date);
  for (const { card, books } of letters)
    for (const book of books) files.noteLetter(`${date} letter to ${card} for ${book}`);
  return letters;
}
