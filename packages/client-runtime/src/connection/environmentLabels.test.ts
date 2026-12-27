import { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  compactEnvironmentLabels,
  distinctEnvironmentLabel,
  distinctEnvironmentLabels,
} from "./environmentLabels.ts";

const sshBuild = (environmentId: string, port: number | null) =>
  ({
    environmentId,
    label: "Build",
    displayUrl: "dev@gateway.example.com",
    entry: {
      target: { _tag: "SshConnectionTarget" },
      profile: Option.some({
        _tag: "SshConnectionProfile",
        target: { alias: "gw", hostname: "gateway.example.com", username: "dev", port },
      }),
    },
  }) as unknown as Parameters<typeof distinctEnvironmentLabel>[0];

describe("environment labels", () => {
  it("widens same-named machine labels until each one is unique", () => {
    const first = sshBuild("env-aaaa-11111111", 2222);
    const second = sshBuild("env-bbbb-22222222", 2223);
    expect([first, second].map((env) => distinctEnvironmentLabel(env, [first, second]))).toEqual([
      "Build · dev@gateway.example.com:2222",
      "Build · dev@gateway.example.com:2223",
    ]);
    const samePort = sshBuild("env-cccc-33333333", 2222);
    expect(distinctEnvironmentLabel(samePort, [first, samePort])).toBe(
      "Build · dev@gateway.example.com:2222 · 33333333",
    );
  });

  it("tells servers on one computer apart by where they keep their data", () => {
    const server = (environmentId: string, displayUrl: string, folder?: string) =>
      ({
        ...sshBuild(environmentId, null),
        displayUrl,
        serverConfig: folder && { keybindingsConfigPath: `${folder}/keybindings.json` },
      }) as Parameters<typeof distinctEnvironmentLabel>[0];
    const label = (...all: ReturnType<typeof server>[]) =>
      all.map((each) => distinctEnvironmentLabel(each, all));
    const real = server("real", "http://127.0.0.1:3773", "/home/dev/.weave/userdata");
    const copy = server("copy", "http://127.0.0.1:4100", "/home/dev/work/app/.weave/dev");
    expect(label(real, copy)).toEqual([
      "Build · ~/.weave/userdata",
      "Build · ~/work/app/.weave/dev",
    ]);
    // Two computers keep their data in the same folder, so the address has to tell them apart.
    const other = server("other", "http://10.0.0.2:3773", "/home/dev/.weave/userdata");
    expect(label(real, other)).toEqual(["Build · 127.0.0.1:3773", "Build · 10.0.0.2:3773"]);
    // One that never connected has said nothing about its data.
    expect(label(real, server("new", "http://10.0.0.3:3773"))).toEqual([
      "Build · ~/.weave/userdata",
      "Build · 10.0.0.3:3773",
    ]);
    expect(label(real)).toEqual(["Build"]);
  });

  it("shortens a name that extends another server's to what it adds", () => {
    const named = (label: string) => ({
      environmentId: EnvironmentId.make(label),
      label,
      displayUrl: null,
    });
    const all = ["Workstation", "Workstation (test copy)", "Laptop (blue)"].map(named);
    expect(all.map((each) => distinctEnvironmentLabels(each, all).short)).toEqual([
      "",
      "test copy",
      "",
    ]);
  });

  it("shortens what tells servers apart to the folders that differ", () => {
    const short = (...folders: string[]) => {
      const all = folders.map(
        (folder, index) =>
          ({
            ...sshBuild(`server-${index}`, null),
            serverConfig: { keybindingsConfigPath: `${folder}/keybindings.json` },
          }) as Parameters<typeof distinctEnvironmentLabels>[0],
      );
      return all.map((each) => distinctEnvironmentLabels(each, all).short);
    };
    expect(short("/home/dev/app/demo-main/userdata", "/home/dev/app/demo-copy/userdata")).toEqual([
      "demo-main",
      "demo-copy",
    ]);
    // Every folder of the first is in the second too, so it takes two to tell it apart.
    expect(short("/home/dev/.weave/userdata", "/home/dev/lab/7/.weave/userdata")).toEqual([
      "~/.weave",
      "7",
    ]);
    expect(short("/home/dev/.weave/userdata")).toEqual([""]);
  });

  it("puts what tells a server apart first, where a cut name still shows it", () => {
    const named = (label: string, folder?: string) => ({
      environmentId: EnvironmentId.make(folder ?? label),
      label,
      displayUrl: null,
      serverConfig: folder ? { keybindingsConfigPath: `${folder}/keybindings.json` } : null,
    });
    const all = [
      named("Build", "/home/dev/app/demo-main/userdata"),
      named("Build", "/home/dev/app/demo-copy/userdata"),
      named("Workstation"),
      named("Workstation (test copy)"),
    ];
    expect([...compactEnvironmentLabels(all).values()]).toEqual([
      "demo-main · Build",
      "demo-copy · Build",
      "Workstation",
      "test copy · Workstation",
    ]);
  });
});
