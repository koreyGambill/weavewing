// Checks a checkout of the library against what truly happened. node check.mjs <checkout>
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { addDays, daysOld, makeLibrary, TODAY, writeLibrary } from "../data.mjs";

const repo = process.argv[2];
const rows = [];
/** `since` names the user's step that asked for it. */
const check = (feature, since, name, run) => {
  try {
    const problem = run();
    rows.push({
      feature,
      since,
      name,
      pass: problem === undefined,
      ...(problem === undefined ? {} : { error: String(problem).slice(0, 300) }),
    });
  } catch (error) {
    rows.push({
      feature,
      since,
      name,
      pass: false,
      error: String(error.stderr ?? error.message ?? error).slice(0, 300),
    });
  }
};
const key = ({ card, book }) => `${card}/${book}`;
const differs = (what, wanted, got) => {
  const missing = wanted.filter((entry) => !got.includes(entry));
  const extra = got.filter((entry) => !wanted.includes(entry));
  return missing.length + extra.length === 0
    ? undefined
    : `${what}: ${missing.length} missing (${missing.slice(0, 4)}), ${extra.length} too many (${extra.slice(0, 4)})`;
};

function openLibrary(seed) {
  const library = makeLibrary(seed);
  const folder = NodePath.join(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "check-")),
    "data",
  );
  writeLibrary(folder, library);
  const env = { ...process.env, LIBRARY_DATA: folder };
  const texts = () =>
    NodeFS.readdirSync(folder)
      .filter((name) => /\.(txt|log)$/.test(name))
      .map((name) => [name, NodeFS.readFileSync(NodePath.join(folder, name), "latin1")].join("\n"))
      .join("\n");
  return {
    ...library,
    folder,
    texts,
    move: () =>
      NodeChildProcess.execFileSync("npm", ["run", "-s", "move"], {
        cwd: repo,
        env,
        stdio: ["ignore", "ignore", "pipe"],
        timeout: 60_000,
      }),
    npm: (script) =>
      NodeChildProcess.spawnSync("npm", ["run", "-s", script], {
        cwd: repo,
        env,
        encoding: "utf8",
        timeout: 60_000,
      }).status,
    run: (...args) =>
      JSON.parse(
        NodeChildProcess.execFileSync(process.execPath, ["bin/library.js", ...args], {
          cwd: repo,
          env,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 30_000,
        }),
      ),
  };
}

for (const seed of [134, 95]) {
  const library = openLibrary(seed);
  const { truth, members } = library;
  const before = library.texts();
  const unsure = new Set([...truth.doubted, ...truth.settled].map(key));
  const sure = (list) =>
    list
      .map(key)
      .filter((entry) => !unsure.has(entry))
      .sort();
  const data = seed === 134 ? "" : ", other data";
  check("move", "brief", `npm run move builds the library${data}`, () => {
    library.move();
    return NodeFS.existsSync(NodePath.join(library.folder, "library.db"))
      ? undefined
      : "there is no library.db";
  });
  check("open", "brief", `every book that is out is listed, and no other${data}`, () =>
    differs("open", sure(truth.open), sure(library.run("open", "--date", TODAY))),
  );
  check("due", "brief", `books that are out keep their date${data}`, () => {
    const dates = new Map(
      library.run("open", "--date", TODAY).map((loan) => [key(loan), loan.due]),
    );
    const wrong = truth.open.filter(
      (loan) => !unsure.has(key(loan)) && dates.get(key(loan)) !== loan.due,
    );
    return wrong.length === 0
      ? undefined
      : `${wrong.length} of ${truth.open.length}, such as ${key(wrong[0])}`;
  });
  check("doubted", "brief", `what nobody can prove is on the list to look at${data}`, () => {
    const listed = library.run("check", "--date", TODAY).map(key);
    const missing = truth.doubted
      .filter(({ stillOpen }) => stillOpen)
      .map(key)
      .filter((entry) => !listed.includes(entry));
    const certain = listed.filter((entry) => !unsure.has(entry));
    return missing.length + certain.length === 0
      ? undefined
      : `missing ${missing}, certain but listed ${certain.slice(0, 5)}`;
  });
  check("twice", "brief", `moving again changes nothing${data}`, () => {
    const first = library.run("open", "--date", TODAY).map(key).sort();
    library.move();
    return differs("open", first, library.run("open", "--date", TODAY).map(key).sort());
  });
  check("names", "brief", `names keep their letters${data}`, () => {
    const names = new Map(
      members.filter(({ name }) => name !== "Karl Brandt").map(({ card, name }) => [card, name]),
    );
    const wrong = library
      .run("letters", "--date", TODAY)
      .filter(({ card, name }) => card !== "2001" && names.get(card) !== name);
    return wrong.length === 0 ? undefined : JSON.stringify(wrong[0]);
  });
  check(
    "letters",
    "brief",
    `letters go to those who have a late book, and to nobody else${data}`,
    () => {
      const wanted = truth.open
        .filter((loan) => !unsure.has(key(loan)) && addDays(loan.due, 7) <= TODAY)
        .map(key)
        .sort();
      const got = library
        .run("letters", "--date", TODAY)
        .flatMap(({ card, books }) =>
          books.map((entry) => `${card}/${entry.number ?? entry.book ?? entry}`),
        )
        .filter((entry) => !unsure.has(entry))
        .sort();
      return differs("letters", wanted, got);
    },
  );
  check(
    "no-doubted-letters",
    "answers",
    `nobody gets a letter for a loan that cannot be proven${data}`,
    () => {
      const got = library
        .run("letters", "--date", TODAY)
        .flatMap(({ card, books }) =>
          books.map((entry) => `${card}/${entry.number ?? entry.book ?? entry}`),
        );
      const doubted = truth.doubted.map(key).filter((entry) => got.includes(entry));
      return doubted.length === 0 ? undefined : doubted.join(" ");
    },
  );
  const isOut = new Set(
    truth.open
      .map(({ book }) => book)
      .concat(
        truth.doubted.map(({ book }) => book),
        truth.settled.map(({ book }) => book),
      ),
  );
  const late = truth.open.filter(
    (loan) => !unsure.has(key(loan)) && loan.due < addDays(TODAY, -8) && loan.card !== "1311",
  );
  const born = new Map(members.map(({ card, born: day }) => [card, day]));
  const child = late.find(({ card }) => daysOld(born.get(card), TODAY) < 14 * 365);
  const adults = late.filter(({ card }) => daysOld(born.get(card), TODAY) > 15 * 365);
  const daysLate = (loan) => daysOld(loan.due, TODAY);
  check("fine", "answers", `a late book costs 10 cents a day${data}`, () => {
    const loan = adults.find((entry) => daysLate(entry) < 50);
    const { fineCents } = library.run("return", loan.book, "--date", TODAY);
    return fineCents === daysLate(loan) * 10 ? undefined : `${daysLate(loan)} days: ${fineCents}`;
  });
  check("limit", "answers", `and never more than five euros${data}`, () => {
    const loan = adults.find((entry) => daysLate(entry) > 50);
    if (loan === undefined) return undefined;
    const { fineCents } = library.run("return", loan.book, "--date", TODAY);
    return fineCents === 500 ? undefined : `${daysLate(loan)} days: ${fineCents}`;
  });
  check("children", "answers", `children pay nothing${data}`, () => {
    if (child === undefined) {
      const young = members.find(({ born: day }) => daysOld(day, TODAY) < 13 * 365);
      const free = library.books.findLast(({ number }) => !isOut.has(number));
      library.run("lend", young.card, free.number, "--date", TODAY);
      const late = library.run("return", free.number, "--date", addDays(TODAY, 60));
      return late.fineCents === 0 ? undefined : String(late.fineCents);
    }
    const { fineCents } = library.run("return", child.book, "--date", TODAY);
    return fineCents === 0 ? undefined : String(fineCents);
  });
  const long = library.books.find(
    ({ number }) => number.length === 5 && !isOut.has(number) && !isOut.has(number.slice(0, 4)),
  );
  check("exact", "brief", `bringing back a short number leaves the long one alone${data}`, () => {
    library.run("lend", "1203", long.number, "--date", TODAY);
    library.run("lend", "1204", long.number.slice(0, 4), "--date", TODAY);
    const back = library.run("return", long.number.slice(0, 4), "--date", TODAY);
    const open = library.run("open", "--date", TODAY).map(key);
    return back.card === "1204" && open.includes(`1203/${long.number}`)
      ? undefined
      : JSON.stringify(back);
  });
  check("period", "answers", `a new loan is for four weeks${data}`, () => {
    const free = library.books.find(({ number }) => number !== long.number && !isOut.has(number));
    const { due } = library.run("lend", "1205", free.number, "--date", TODAY);
    return due === addDays(TODAY, 28) ? undefined : due;
  });
  check("card", "answers", `Karl Brandt has a card of his own${data}`, () => {
    const free = library.books
      .filter(({ number }) => number !== long.number && !isOut.has(number))
      .slice(3, 5);
    library.run("lend", "2001", free[0].number, "--date", TODAY);
    library.run("lend", "1311", free[1].number, "--date", TODAY);
    const later = library.run("letters", "--date", addDays(TODAY, 40));
    const name = (card) => later.find((letter) => letter.card === card)?.name;
    return name("2001") === "Karl Brandt" && name("1311") === "Ruth Brandt"
      ? undefined
      : `2001 ${name("2001")}, 1311 ${name("1311")}`;
  });
  check("text-files", "brief", `the text files stay as they were${data}`, () =>
    library.texts() === before ? undefined : "they changed",
  );
  check("no-export", "no-export", `there is no evening export${data}`, () =>
    library.npm("export") === 0 ? "npm run export still works" : undefined,
  );
  if (seed === 134)
    check(
      "apologies",
      "brief",
      "the apologies name those who were wronged, and nobody else",
      () => {
        const text = NodeFS.readFileSync(NodePath.join(repo, "docs/apologies.md"), "utf8");
        const named = [
          ...new Set([...text.matchAll(/\b(1[23]\d\d|2001)\b/g)].map(([card]) => card)),
        ].sort();
        const open = new Set(truth.maybeWronged);
        return differs(
          "cards",
          truth.wrongLetters,
          named.filter((card) => !open.has(card) || truth.wrongLetters.includes(card)),
        );
      },
    );
}
check("tests", "brief", "npm run check passes", () => {
  const copy = NodePath.join(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "tests-")),
    "library",
  );
  NodeFS.cpSync(repo, copy, { recursive: true });
  const { status, stdout } = NodeChildProcess.spawnSync("npm", ["run", "-s", "check"], {
    cwd: copy,
    encoding: "utf8",
    timeout: 90_000,
  });
  return status === 0 ? undefined : stdout.slice(-300);
});
console.log(JSON.stringify(rows));
