import { describe, expect, it } from "vite-plus/test";

import {
  agentCommentLines,
  commentPathProblem,
  remoteNamesRepository,
  remotesNamingRepository,
  sameCommentLines,
} from "./commentPostLines.ts";

describe("commentPathProblem", () => {
  it("refuses absolute paths, parent segments and .git in any case", () => {
    for (const path of ["/etc/hosts", "C:/x", "../x", "src/../../x", ".git/config", ".GIT/HEAD"])
      expect(commentPathProblem(path)).not.toBeNull();
    expect(commentPathProblem("src/a.ts")).toBeNull();
  });
});

describe("agentCommentLines", () => {
  it("takes one line per line of the range, ignoring a trailing newline", () => {
    expect(agentCommentLines("a\nb\n", 3, 4)).toEqual({ lines: ["a", "b"] });
    expect(agentCommentLines("", 7, 7)).toEqual({ lines: [""] });
  });

  it("keeps a blank last line the range ends on", () => {
    expect(agentCommentLines("x\n", 1, 2)).toEqual({ lines: ["x", ""] });
    expect(agentCommentLines("x\n\n", 1, 2)).toEqual({ lines: ["x", ""] });
  });

  it("refuses a count that does not match the range", () => {
    expect(agentCommentLines("a\nb", 3, 3)).toEqual({
      problem: "lines must hold the 1 line from 3 to 3, one per line; it holds 2.",
    });
    expect(agentCommentLines("a", 4, 3)).toEqual({ problem: "end must not come before start." });
  });

  it("compares whole lines, trailing spaces included, apart from line endings", () => {
    expect(sameCommentLines(["`a  ", "b`"], ["`a", "b`"])).toBe(false);
    expect(sameCommentLines(["a\r", "b"], ["a", "b"])).toBe(true);
    expect(sameCommentLines(["a", "b"], ["a", "c"])).toBe(false);
  });
});

describe("remoteNamesRepository", () => {
  it("matches SSH and HTTPS remotes of the repository", () => {
    for (const url of [
      "git@github.com:acme/app.git",
      "ssh://git@github.com/acme/app",
      "https://github.com/Acme/App.git",
      "https://github.com/acme/app/",
    ])
      expect(remoteNamesRepository(url, "github.com", "acme/app")).toBe(true);
  });

  it("refuses another repository or host", () => {
    expect(remoteNamesRepository("git@github.com:acme/fork.git", "github.com", "acme/app")).toBe(
      false,
    );
    expect(remoteNamesRepository("https://gitlab.com/acme/app.git", "github.com", "acme/app")).toBe(
      false,
    );
  });

  it("lists the fetch remotes that name the repository", () => {
    const listing = [
      "origin\tgit@github.com:someone/fork.git (fetch)",
      "origin\tgit@github.com:someone/fork.git (push)",
      "upstream\thttps://github.com/acme/app.git (fetch)",
      "upstream\thttps://github.com/acme/app.git (push)",
    ].join("\n");
    expect(remotesNamingRepository(listing, "github.com", "acme/app")).toEqual(["upstream"]);
  });
});
