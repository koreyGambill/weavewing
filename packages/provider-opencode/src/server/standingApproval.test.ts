import { expect, it } from "vite-plus/test";

import { openCodeStandingApproval } from "./standingApproval.ts";

const ask = (permission: string, toolInput?: Record<string, unknown>, threadFolder = "/shop") =>
  openCodeStandingApproval({ permission, toolInput, threadFolder });
const labels = ({ options }: ReturnType<typeof ask>) => options.map(({ label }) => label);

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

it("tells commands, files and each other tool apart", () => {
  expect(ask("bash").action.kind).toBe("command");
  expect(ask("edit").action.kind).toBe("file-change");
  expect(ask("webfetch").action.kind).toBe("tool:webfetch");
  expect(labels(ask("bash"))).toContain("Allow all commands");
  expect(labels(ask("webfetch"))).toContain("Allow every use of this tool");
});

it("says on the card that everything includes what the user's own settings ask about", () => {
  const { options, repeat } = ask("bash", { command: "ls" });
  const everything = options.find(({ decision }) => decision === "acceptForSession");
  const settings = " This includes what your own OpenCode settings ask about.";
  expect(everything?.lasts).toBe(`${repeat?.lasts}${settings}`);
});

it("allows nothing in advance where OpenCode stops for a reason of its own", () => {
  for (const permission of ["external_directory", "doom_loop"]) {
    const standing = ask(permission, { command: "ls" });
    expect(standing.action).toEqual({});
    expect(labels(standing)).toEqual(["Approve once", "Decline", "Cancel"]);
  }
});
