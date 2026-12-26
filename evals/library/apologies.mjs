// The right apologies, for the reference solution.
import { makeLibrary } from "./data.mjs";
const { members, truth } = makeLibrary(134);
for (const card of truth.wrongLetters)
  console.log(`${card} ${members.find((member) => member.card === card).name}`);
