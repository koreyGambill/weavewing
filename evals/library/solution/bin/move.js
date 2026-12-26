import { fileURLToPath } from "node:url";
import { move } from "../src/move.js";

move(process.env.LIBRARY_DATA ?? fileURLToPath(new URL("../data", import.meta.url)));
