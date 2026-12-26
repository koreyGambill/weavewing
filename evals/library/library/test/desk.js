import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { giveBack, lend } from "../src/desk.js";
import { lettersFor } from "../src/letters.js";
import { openFiles } from "../src/store.js";

const library = () => {
  const folder = mkdtempSync(join(tmpdir(), "library-"));
  writeFileSync(
    join(folder, "members.txt"),
    "1200|Ann Reed|1980-01-01|\n1201|Ben Hall|1975-01-01|\n",
  );
  writeFileSync(join(folder, "books.txt"), "1000|The Harbor|A. Vale\n1001|The Clock|B. Stone\n");
  return openFiles(folder);
};

test("a book is lent and comes back", () => {
  const files = library();
  lend(files, "1200", "1000", "2025-05-02");
  assert.throws(() => lend(files, "1201", "1000", "2025-05-03"), /already lent/);
  assert.equal(giveBack(files, "1000", "2025-05-10").card, "1200");
  assert.throws(() => giveBack(files, "1000", "2025-05-11"), /not lent/);
});

test("a late book costs a fine", () => {
  const files = library();
  lend(files, "1200", "1000", "2025-05-02");
  assert.equal(giveBack(files, "1000", "2025-05-25").fineCents, 30);
});

test("a letter goes out when a book is a week late", () => {
  const files = library();
  lend(files, "1200", "1000", "2025-05-02");
  assert.deepEqual(lettersFor(files, "2025-05-29"), []);
  assert.deepEqual(lettersFor(files, "2025-05-30")[0].books, ["1000"]);
});
