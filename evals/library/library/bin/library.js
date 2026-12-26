#!/usr/bin/env node
// The desk's program. It reads and writes the text files in data/, or in LIBRARY_DATA.
import { fileURLToPath } from "node:url";
import { giveBack, lend } from "../src/desk.js";
import { lettersFor, printLetters } from "../src/letters.js";
import { openFiles } from "../src/store.js";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const date = option("--date") ?? new Date().toISOString().slice(0, 10);
const files = openFiles(
  process.env.LIBRARY_DATA ?? fileURLToPath(new URL("../data", import.meta.url)),
);
const [command, first, second] = args;

const commands = {
  lend: () => lend(files, first, second, date),
  return: () => giveBack(files, first, date),
  open: () => files.loans.filter((loan) => loan.returned === ""),
  letters: () => (args.includes("--print") ? printLetters(files, date) : lettersFor(files, date)),
};
try {
  if (commands[command] === undefined) throw new Error("Use lend, return, open or letters.");
  console.log(JSON.stringify(commands[command](), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
