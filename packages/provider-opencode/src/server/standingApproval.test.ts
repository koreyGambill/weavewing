import { expect, it } from "vite-plus/test";

import { openCodeStandingApproval } from "./standingApproval.ts";

const ask = (permission: string, toolInput?: Record<string, unknown>, threadFolder = "/shop") =>
  openCodeStandingApproval({ permission, toolInput, threadFolder });

it("offers this command only with the whole command and a folder inside the thread's", () => {
  const plain = ask("bash", { command: "echo a && echo b", description: "Greets" });
  expect(plain.repeat?.allows).toBe("Only `echo a && echo b` in this folder.");
  expect(plain.prompt).toBe("echo a && echo b");
  const same = ask("shell", { command: "echo a && echo b", workdir: "/shop" });
  expect(same.repeat).toBeDefined();
  expect(ask("bash", { command: "ls", workdir: "api" }).action.exact).not.toBe(
    ask("bash", { command: "ls" }).action.exact,
  );
  for (const input of [
    undefined,
    {},
    { command: "ls", workdir: "/etc" },
    { command: "ls", workdir: "../shop2" },
    { command: "ls", workdir: "~/shop" },
    { command: "ls", workdir: "$HOME" },
    { command: "ls", workdir: "api", cwd: "web" },
    { command: "ls", workdir: 1 },
    { command: "cd api && ls" },
  ])
    expect(ask("bash", input).repeat).toBeUndefined();
  expect(
    openCodeStandingApproval({
      permission: "bash",
      toolInput: { command: "ls" },
      threadFolder: undefined,
    }).repeat,
  ).toBeUndefined();
});

it("offers all commands with a note about the user's own settings, and nothing else of a kind", () => {
  for (const permission of ["bash", "edit", "webfetch", "external_directory", "doom_loop"]) {
    const { action, options, repeat } = ask(permission, { command: "ls" });
    const all = options.find(({ decision }) => decision === "acceptForSession");
    const command = permission === "bash";
    expect(action.kind).toBe(command ? "command" : undefined);
    expect(all?.label).toBe(command ? "Allow all commands" : undefined);
    if (command) expect(all?.lasts).toContain("commands your own OpenCode settings ask about");
    expect(repeat !== undefined).toBe(command);
  }
});
