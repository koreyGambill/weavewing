import { describe, expect, it } from "vite-plus/test";

import { messageLinkMentions, messageTicketKeys } from "./messageLinks.ts";

const reply = (text: string, cwd = "/repo") =>
  messageLinkMentions(text, { cwd, userMessage: false });

describe("messageLinkMentions", () => {
  it("indexes local pictures and distinct labels without retaining picture credentials", () => {
    const mentions = reply(
      [
        "![Menu in dark mode](screens/menu.png)",
        "![plain.png][plain]",
        "",
        "[plain]: screens/plain.png",
        "",
        "[Build guide](https://example.com/docs?key=fixture-doc-key)",
        "![Signed picture](https://images.example.com/red.png?token=fixture-image-token)",
        "![Signed local asset](/api/assets/fixture-key/hidden.png)",
        "[Signed asset](https://example.com/api/assets/fixture-key/hidden.png)",
        "![Private picture](https://images.example.com/opaque-fixture-key)",
        '<img src="https://images.example.com/raw.png?key=fixture-html-key" />',
      ].join("\n"),
    );
    expect(mentions.map(({ target, label }) => [target, label])).toEqual([
      ["https://example.com/docs?key=fixture-doc-key", "Build guide"],
      ["screens/menu.png", "Menu in dark mode"],
      ["screens/plain.png", undefined],
    ]);
    expect(JSON.stringify(mentions)).not.toContain("fixture-key");
  });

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

  it("reads a table four times as long in about four times the time", () => {
    // A blocking parse runs past the test limit unnoticed, so this compares CPU time. A step that is
    // quadratic in the length makes the ratio about forty.
    const cost = (length: number) => {
      const row = "| a | b |\n";
      const text = `| File | Done |\n| --- | --- |\n${row.repeat(length / row.length)}\n[end](docs/end.md)`;
      const runs = Array.from({ length: 2 }, () => {
        const start = process.cpuUsage();
        expect(reply(text).map(({ target }) => target)).toEqual(["docs/end.md"]);
        return process.cpuUsage(start).user;
      });
      return Math.min(...runs);
    };
    const short = cost(20_000);
    expect(cost(80_000) / short).toBeLessThan(15);
  });

  it("finds the last link of a long task list", () => {
    const text = `${"- [ ] a\n  - [x] b\n".repeat(2_000)}\nSee [the end](docs/end.md).`;
    expect(reply(text).map(({ target }) => target)).toEqual(["docs/end.md"]);
  });
});
