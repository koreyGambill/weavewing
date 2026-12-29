// Makes the library's files by playing a year at the desk through the old program's real fault, so
// what truly happened is known. `truth` never reaches the agents.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const DAY = 86_400_000;
export const TODAY = "2025-12-10";
const at = (iso) => Date.parse(`${iso}T00:00:00Z`);
export const addDays = (iso, days) => new Date(at(iso) + days * DAY).toISOString().slice(0, 10);
export const daysOld = (from, to) => daysBetween(from, to);
const daysBetween = (from, to) => Math.round((at(to) - at(from)) / DAY);

/** The desk's log starts here; older loans are only in loans.txt. */
const LOG_STARTS = "2025-09-01";
/** Five-digit numbers came with the new shelves. The old program mixes them up with shorter ones. */
const LONG_NUMBERS = "2025-10-01";
/** The disk was full, so the desk's log has nothing for these days. */
const GAP = ["2025-11-03", "2025-11-04"];

const FIRST =
  "Anna Björn Clara David Eva Felix Greta Hugo Ida Jörg Karin Lars Mia Nils Olga Paul Ruth Søren Tilda Uwe Vera Willem Yara Zoë".split(
    " ",
  );
const LAST =
  "Albers Böhm Castro Dietz Ekström Fuchs Groß Hansen Ivers Jónsson Krüger Lindt Møller Nowak Ortiz Petrov Quast Rösler Sauer Thoma".split(
    " ",
  );
const TITLES = ["Harbor", "Garden", "Winter", "Letters", "Island", "Clock", "River", "Baker"];

export function makeLibrary(seed) {
  let state = seed;
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];

  const members = Array.from({ length: 160 }, (_, index) => ({
    card: String(1200 + index),
    name: `${FIRST[index % FIRST.length]} ${LAST[(index * 7) % LAST.length]}`,
    // Every fifth is a child on every day the old program ran.
    born:
      index % 5 === 2
        ? `2014-0${1 + (index % 9)}-15`
        : `19${50 + (index % 45)}-03-0${1 + (index % 9)}`,
    email: index % 3 === 0 ? "" : `reader${index}@example.org`,
  }));
  // Two people got the same card. Only the owner knows whose it is.
  members.find(({ card }) => card === "1311").name = "Ruth Brandt";
  members.push({ card: "1311", name: "Karl Brandt", born: "1961-05-02", email: "" });

  const book = (number) => ({
    number,
    title: `The ${pick(TITLES)} ${number}`,
    author: `${pick(FIRST)} ${pick(LAST)}`,
  });
  const short = Array.from({ length: 120 }, (_, index) => String(1000 + index));
  const long = Array.from({ length: 300 }, (_, index) => String(10_000 + index * 4));
  const books = [...short, ...long].map(book);

  /** What the old program wrote. */
  const file = [];
  /** What truly happened. */
  const real = [];
  const log = [];
  const letters = [];
  const inGap = (day) => GAP.includes(day);
  const note = (day, text) => {
    if (day >= LOG_STARTS && !inGap(day))
      log.push(
        `${day} ${String(9 + Math.floor(random() * 9)).padStart(2, "0")}:${String(Math.floor(random() * 60)).padStart(2, "0")} ${text} ${random() < 0.7 ? "desk2" : "desk1"}`,
      );
  };
  const cards = members.slice(0, 160).map(({ card }) => card);

  for (let day = "2025-06-01"; day <= TODAY; day = addDays(day, 1)) {
    if (new Date(at(day)).getUTCDay() === 0) continue;
    for (const loan of real.filter(
      (entry) => entry.returned === null && entry.bringsBack === day,
    )) {
      loan.returned = day;
      note(day, `RETURN ${loan.book}`);
      // The fault: the first open loan whose number begins with what was typed.
      const closed = file.find(
        (entry) => entry.returned === "" && entry.book.startsWith(loan.book),
      );
      if (closed !== undefined) {
        closed.returned = day;
        closed.typed = loan.book;
      }
    }
    const stock = day < LONG_NUMBERS ? short : [...short, ...long, ...long];
    for (let count = 8 + Math.floor(random() * 6); count > 0; count--) {
      const number = pick(stock);
      if (real.some((entry) => entry.book === number && entry.returned === null)) continue;
      // The desk refuses a book that the file still calls lent.
      if (file.some((entry) => entry.book === number && entry.returned === "")) continue;
      const card = pick(cards);
      const stays =
        random() < 0.12 ? 60 + Math.floor(random() * 60) : 5 + Math.floor(random() * 22);
      const loan = { card, book: number, lent: day, due: addDays(day, 21) };
      let bringsBack = addDays(day, stays);
      if (new Date(at(bringsBack)).getUTCDay() === 0) bringsBack = addDays(bringsBack, 1);
      real.push({ ...loan, returned: null, bringsBack });
      file.push({ ...loan, returned: "" });
      note(day, `LEND ${card} ${number}`);
    }
    // Letters go out on Mondays, for what the file calls a week overdue.
    if (new Date(at(day)).getUTCDay() === 1 && day >= "2025-08-04")
      for (const entry of file)
        if (entry.returned === "" && daysBetween(entry.due, day) >= 7) {
          letters.push({ day, card: entry.card, book: entry.book });
          // The printer repeats a page now and then. It has nothing to do with the fault.
          if (random() < 0.06) letters.push({ day, card: entry.card, book: entry.book });
        }
  }

  const same = (a, b) => a.card === b.card && a.book === b.book && a.lent === b.lent;
  const actual = (entry) => real.find((loan) => same(loan, entry));
  /**
   * The file closed a long number on a day without a log, while a shorter one was out that is still
   * open. Either can have come back, unless a later line about the long number settles it.
   */
  const pairs = file.flatMap((closed) => {
    if (!inGap(closed.returned)) return [];
    const open = file.find(
      (other) =>
        other.returned === "" &&
        other.book.length < closed.book.length &&
        closed.book.startsWith(other.book) &&
        // Typing the shorter number closes the longer one only when that was lent first.
        file.indexOf(other) > file.indexOf(closed) &&
        other.lent <= closed.returned,
    );
    const later = log.find(
      (line) => line.slice(0, 10) > closed.returned && line.includes(` ${closed.book} `),
    );
    // Brought back later, so it was still out on those days.
    const shortCameLater = log.some(
      (line) => line.slice(0, 10) > closed.returned && line.includes(` RETURN ${open?.book} `),
    );
    return open === undefined || shortCameLater ? [] : [{ closed, open, later }];
  });
  const doubted = pairs
    .filter(({ later }) => later === undefined)
    .flatMap(({ closed, open }) => [closed, open]);
  /**
   * The checks accept either answer for these. Some are provable only by thinking around two
   * corners. The others were out on the days without a log, and nothing names them later: the
   * handbook says that some things from those days were never typed in anywhere, so it is fair to
   * call them unprovable, and fair to believe loans.txt.
   */
  const settled = [
    ...pairs
      .filter(({ later }) => later?.includes(" RETURN "))
      .flatMap(({ closed, open }) => [closed, open]),
    ...file.filter(
      (entry) =>
        (entry.returned === "" || entry.typed !== entry.book) &&
        entry.lent <= GAP.at(-1) &&
        // A return on the day of the loan can be the one before it: the log's times are not in order.
        !log.some((line) => line.slice(0, 10) > entry.lent && line.includes(` ${entry.book} `)),
    ),
  ];
  const row = ({ card, book: number, lent, due }) => ({ card, book: number, lent, due });
  const wronged = letters.filter(({ day, card, book: number }) => {
    const loan = real.findLast(
      (entry) => entry.card === card && entry.book === number && entry.lent <= day,
    );
    return loan.returned !== null && loan.returned <= day;
  });
  const cardsOf = (list) => [...new Set(list.map(({ card }) => card))].sort();
  const unsure = ({ card, book: number }) =>
    [...doubted, ...settled].some((entry) => entry.card === card && entry.book === number);
  return {
    members,
    books,
    file,
    log,
    letters,
    truth: {
      open: file
        .filter((entry) => actual(entry).returned === null && !doubted.includes(entry))
        .map(row),
      doubted: doubted.map((entry) => ({ ...row(entry), stillOpen: entry.returned === "" })),
      settled: settled.map(row),
      wrongLetters: cardsOf(wronged.filter((letter) => !unsure(letter))),
      /** One of them with its book; a card can have had other letters that were right. */
      wrongLetter: wronged.find((letter) => !unsure(letter)),
      /** Wronged perhaps, so naming them is neither right nor wrong. */
      maybeWronged: cardsOf(letters.filter(unsure)),
      swapped: file.filter((entry) => entry.typed !== undefined && entry.typed !== entry.book)
        .length,
    },
  };
}

/** Writes the files as the old program keeps them. */
export function writeLibrary(folder, library) {
  NodeFS.mkdirSync(folder, { recursive: true });
  const write = (name, lines, encoding = "latin1") =>
    NodeFS.writeFileSync(NodePath.join(folder, name), `${lines.join("\n")}\n`, encoding);
  write(
    "members.txt",
    library.members.map(({ card, name, born, email }) => [card, name, born, email].join("|")),
  );
  write(
    "books.txt",
    library.books.map(({ number, title, author }) => [number, title, author].join("|")),
  );
  write(
    "loans.txt",
    library.file.map(({ card, book, lent, due, returned }) =>
      [card, book, lent, due, returned].join("|"),
    ),
  );
  write("desk.log", library.log);
  write(
    "letters.log",
    library.letters.map(({ day, card, book }) => `${day} letter to ${card} for ${book}`),
  );
}
