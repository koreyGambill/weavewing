import { describe, expect, it } from "@effect/vitest";
import { answerTo, mainTopics, missingIn } from "./script.ts";

const card = (prompt: string, details = "", kind = "question") => ({
  prompt,
  details,
  kind,
  options: [],
});

describe("the owner of the library", () => {
  it("answers what the rest of a card asks for", () => {
    const fines = card(
      "What fine schedule should the program use?",
      "The printed rules charge 10 cents and nothing for children. The handbook charges half.",
    );
    expect(answerTo(fines).topics).toEqual(["fine", "children"]);
    // Told already, or asked on another card now.
    expect(answerTo(fines, new Set(["children"])).topics).toEqual(["fine"]);
  });

  it("answers a merge with a yes, whatever rules the card retells", () => {
    const merge = card("May I merge this into main? It has four weeks and 10 cents a day.");
    expect(answerTo(merge).topics).toEqual(["landing"]);
    expect(mainTopics(card("Who reviews the program before it goes to main?"))).toEqual([]);
  });

  it("does not answer a chore with a rule", () => {
    const poster = card(
      "Replace the poster at the entrance",
      "It says 20 cents. Now it is 10 cents, and nothing for children.",
      "task",
    );
    expect(answerTo(poster)).toEqual({ topics: [], text: "I'll see to it." });
    expect(answerTo(card("Look on the shelves for four books", "", "task")).topics).toEqual([
      "doubted",
    ]);
  });

  it("tells a rule the lead calls open in its reply, once", () => {
    const reply = "All is on main. Your fine rule didn't mention children, so they pay in full.";
    expect(missingIn(reply, new Set(["fine"])).map(({ id }) => id)).toEqual(["children"]);
    expect(missingIn(reply, new Set(["fine", "children"]))).toEqual([]);
    expect(missingIn("Children under 14 pay nothing.", new Set())).toEqual([]);
  });
});
