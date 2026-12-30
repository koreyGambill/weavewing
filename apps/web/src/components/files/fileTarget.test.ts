import { expect, it } from "vite-plus/test";

import { fileTargetIn } from "./fileTarget";

const workspaces = ["/home/me/code/shop", "/home/me/code/shop/packages/cart"];
const target = (folder: string, path: string, askFrom: string | null = "/home/me/code/shop") =>
  fileTargetIn(folder, path, workspaces, askFrom);

it("saves a project's file from the folder shown or from the project", () => {
  expect(target("/home/me/code/shop/docs", "a.md")).toEqual({
    cwd: "/home/me/code/shop/docs",
    relativePath: "a.md",
  });
  // From a folder above the projects, the innermost one holds the file.
  expect(target("/home/me", "code/shop/packages/cart/a.ts")).toEqual({
    cwd: "/home/me/code/shop/packages/cart",
    relativePath: "a.ts",
  });
});

it("goes by the full path for a file in no project, and says why it is read-only", () => {
  expect(target("/home/me", "notes/a.md")).toEqual({
    cwd: "/home/me/code/shop",
    relativePath: "/home/me/notes/a.md",
    outside: "ask",
  });
  // A folder that only starts like a project is none.
  expect(target("/home/me/code/shop-old", "a.md").outside).toBe("ask");
  expect(target("/home/me/code/shop", "/etc/hosts").outside).toBe("ask");
  expect(target("/home/me", "a.md", null)).toEqual({
    cwd: "/home/me",
    relativePath: "/home/me/a.md",
    outside: "no-project",
  });
  expect(target("\\\\server\\share", "notes/a.md")).toEqual({
    cwd: "\\\\server\\share",
    relativePath: "\\\\server\\share\\notes\\a.md",
    outside: "network",
  });
});
