import { describe, expect, it } from "vite-plus/test";

import { messageLinkMentions, messageTicketKeys } from "./messageLinks.ts";

const reply = (text: string, cwd = "/repo") =>
  messageLinkMentions(text, { cwd, userMessage: false });

describe("messageLinkMentions", () => {
  it("lists web links by service and file links by workspace path with their ranges", () => {
    expect(
      reply(
        [
          "PR https://github.com/acme/app/pull/7, ticket https://linear.app/acme/issue/A-1.",
          "See [panel](apps/web/Panel.tsx:57-64), [store](/repo/src/store.ts#L10) and `src/store.ts:3`.",
          "Outside: [log](/tmp/run.log) and https://example.com/docs.",
        ].join("\n"),
      ).map(({ kind, target, line, endLine, workspaceRelative }) => [
        kind,
        target,
        line ?? null,
        endLine ?? null,
        workspaceRelative,
      ]),
    ).toEqual([
      ["github", "https://github.com/acme/app/pull/7", null, null, false],
      ["linear", "https://linear.app/acme/issue/A-1", null, null, false],
      ["web", "https://example.com/docs", null, null, false],
      ["file", "apps/web/Panel.tsx", 57, 64, true],
      ["file", "src/store.ts", 10, null, true],
      ["file", "/tmp/run.log", null, null, false],
      ["file", "src/store.ts", 3, null, true],
    ]);
  });

  it("names each link and cited range once and skips code blocks and context references", () => {
    expect(
      reply(
        [
          "[a](src/a.ts:5) [again](./src/a.ts:5) [range](src/a.ts:5-9)",
          "https://github.com/acme/app https://github.com/acme/app",
          "```\n[hidden](src/hidden.ts)\n```",
        ].join("\n"),
      ).map(({ target, line, endLine }) => `${target}:${line ?? ""}-${endLine ?? ""}`),
    ).toEqual(["https://github.com/acme/app:-", "src/a.ts:5-", "src/a.ts:5-9"]);
  });

  it("keeps only host paths without a workspace", () => {
    expect(
      messageLinkMentions("[a](src/a.ts) and [b](/home/me/b.ts)", {
        cwd: undefined,
        userMessage: false,
      }).map((m) => [m.target, m.workspaceRelative]),
    ).toEqual([["/home/me/b.ts", false]]);
  });

  it("treats a home path outside the workspace as a host path", () => {
    expect(
      reply("[notes](~/notes.md)").map((m) => [m.target, m.identity, m.workspaceRelative]),
    ).toEqual([["~/notes.md", "~/notes.md", false]]);
  });

  it("lists each Bitwing ticket key once, after the message's links", () => {
    expect(
      reply("Start BW-3, then BW-12 and BW-3 again; not XBW-5 or BW-x. [a](src/a.ts)").map(
        ({ kind, target, identity, workspaceRelative }) => [
          kind,
          target,
          identity,
          workspaceRelative,
        ],
      ),
    ).toEqual([
      ["file", "src/a.ts", "src/a.ts", true],
      ["ticket", "BW-3", "BW-3", false],
      ["ticket", "BW-12", "BW-12", false],
    ]);
    expect(messageTicketKeys("BW-7 BW-7 bw-8 BW-9")).toEqual(["BW-7", "BW-9"]);
  });

  it("folds case for workspace paths on Windows only", () => {
    const text = "[a](src/Main.ts) and [b](src/main.ts)";
    expect(reply(text, "C:\\repo").map((m) => m.identity)).toEqual(["src/main.ts"]);
    expect(reply(text).map((m) => m.identity)).toEqual(["src/Main.ts", "src/main.ts"]);
  });
});
