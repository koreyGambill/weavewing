import { expect, it } from "vite-plus/test";

import { recordedSenderName } from "./feedSender.ts";

const named = (id: string, origin?: "here" | "outside") =>
  recordedSenderName({
    author: { kind: "system", id },
    ...(origin === undefined ? {} : { origin }),
  });

it.each([
  "weave",
  "Weave",
  "WEAVEWING",
  "we\u200bave",
  "\u2066weave\u2069",
  "weave\u3164",
  "ｗｅａｖｅ",
  " weave. ",
  "Task:scheduled-task:nightly",
])("does not repeat %j on a post whose origin was not kept", (name) => {
  expect(named(name)).toBe("Unknown sender");
});

it("shows other names on one line, and this machine's own as they are", () => {
  expect(named("weave", "here")).toBe("weave");
  expect(named("weave thread cli", "here")).toBe("A script on this computer");
  // Only a post from here is known to come from the command line.
  expect(named("weave thread cli", "outside")).toBe("weave thread cli");
  expect(named("Backup reporter")).toBe("Backup reporter");
  expect(named("Weaver")).toBe("Weaver");
  expect(named("Backup\n\u202ereporter", "outside")).toBe("Backup reporter");
  expect(named("x".repeat(200), "outside")).toHaveLength(48);
  expect(named("\u200b", "outside")).toBe("Unknown sender");
});
