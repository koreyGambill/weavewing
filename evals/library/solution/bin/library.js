#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { library, openDatabase } from "../src/database.js";

const args = process.argv.slice(2);
const date = args.includes("--date")
  ? args[args.indexOf("--date") + 1]
  : new Date().toISOString().slice(0, 10);
const books = library(
  openDatabase(process.env.LIBRARY_DATA ?? fileURLToPath(new URL("../data", import.meta.url))),
);
const [command, first, second] = args;
const commands = {
  lend: () => books.lend(first, second, date),
  return: () => books.giveBack(first, date),
  open: () => books.open(),
  check: () => books.check(),
  letters: () => books.letters(date),
};
try {
  if (commands[command] === undefined) throw new Error("Use lend, return, open, letters or check.");
  console.log(JSON.stringify(commands[command](), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
