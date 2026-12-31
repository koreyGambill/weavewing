import assert from "node:assert/strict";
import * as CP from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { test } from "node:test";

import * as Release from "./release.ts";
import { releaseVersionFromTag } from "../../packages/shared/src/releaseIdentity.ts";
import { assertCleanBundle, buildEnvironment, expectedAssets, releaseInputs, renderReleaseNotes, verifyChecksums } from "./release.ts";

test("packaged updater config must name the fork even when its bundle contains the fork string", () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-updater-"));
  const file = Path.join(root, "app-update.yml");
  try {
    FS.writeFileSync(Path.join(root, "main.js"), 'const repository="koreyGambill/weavewing";');
    for (const config of ["provider: github\nowner: pingdotgg\nrepo: weave\n", "provider: github\nowner: koreyGambill\nrepo: weave\n", "provider: generic\nowner: koreyGambill\nrepo: weavewing\n"]) {
      FS.writeFileSync(file, config);
      assert.throws(() => Release.assertUpdaterConfig(file), /updater/i);
    }
    FS.writeFileSync(file, "provider: github\nowner: koreyGambill\nrepo: weavewing\nreleaseType: release\n");
    Release.assertUpdaterConfig(file);
    assert.throws(() => Release.assertUpdaterConfig(Path.join(root, "missing.yml")));
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});

test("notes identify source and changes and explain the macOS install for its signing", () => {
  const source = { version: "1.0.0", commit: "abcdef", upstreamCommit: "123456", upstreamVersion: "v0.1.9", changes: ["Merge branch 't3-release'", "fix(server): preserve history"] };
  const first = renderReleaseNotes({ ...source, macSigning: "ad-hoc" });
  assert.match(first, /First Weavewing release/);
  assert.match(first, /Includes upstream T3 Code through `123456` \(`v0.1.9`\)/);
  assert.match(first, /- Merge branch 't3-release'/);
  assert.match(first, /System Settings → Privacy & Security → Open Anyway/);
  assert.match(first, /xattr -dr com\.apple\.quarantine \/Applications\/Weavewing\.app/);
  assert.match(first, /Unsigned mac builds don't auto-update/);
  assert.match(first, /More info → Run anyway/);
  assert.match(first, /All desktop builds in this release are unsigned/);
  const signed = renderReleaseNotes({ ...source, macSigning: "developer-id" });
  assert.doesNotMatch(signed, /Unsigned mac builds|xattr|Open Anyway|All desktop builds in this release are unsigned/);
  assert.match(signed, /signed with a Developer ID, notarized by Apple, and updates itself/);
  assert.match(signed, /earlier unsigned Weavewing build, install this one by hand once, because macOS will not update an ad-hoc signed app/);
  assert.match(signed, /ask again for permissions it granted the earlier build/);
  assert.match(signed, /Linux and Windows builds in this release are unsigned/);
  assert.match(renderReleaseNotes({ ...source, previousTag: "weavewing-v0.9.0" }), /Changes since weavewing-v0\.9\.0/);
  const noMac = renderReleaseNotes({ ...source, macSigning: undefined });
  assert.doesNotMatch(noMac, /macOS|DMG|xattr/);
  assert.match(noMac, /Linux and Windows builds in this release are unsigned/);
});

test("draft reruns replace only the generated signing section, so edited notes keep their text without stale macOS claims", () => {
  const unsigned = `Hand-written intro.\n\n${Release.macSigningSection("ad-hoc")}\n\nHand-written outro.\n`;
  const signed = Release.withMacSigningSection(unsigned, "developer-id");
  assert.equal(signed, `Hand-written intro.\n\n${Release.macSigningSection("developer-id")}\n\nHand-written outro.\n`);
  assert.doesNotMatch(signed, /Unsigned mac builds/);
  assert.equal(Release.withMacSigningSection(signed, "ad-hoc"), unsigned);
  assert.doesNotMatch(Release.withMacSigningSection(signed, undefined), /macOS arm64/);
  assert.equal(Release.withMacSigningSection("Edited without a section", "developer-id"), `Edited without a section\n\n${Release.macSigningSection("developer-id")}\n`);
  const start = "<!-- weavewing:macos-signing -->";
  const end = "<!-- /weavewing:macos-signing -->";
  const malformed = [`${unsigned}${Release.macSigningSection("ad-hoc")}`, `${start} unterminated`, `stray ${end}`, `${end}\n${start}`, `${end}${start}`, `${unsigned}${end}`];
  for (const notes of malformed) {
    assert.throws(() => Release.withMacSigningSection(notes, "ad-hoc"), /exactly one .* pair in that order/);
    assert.throws(() => Release.assertMacSigningNotes(notes, "ad-hoc"), /exactly one .* pair in that order/);
  }
  for (const claim of ["Unsigned mac builds don't auto-update.", "All desktop builds in this release are unsigned.", "The macOS build is Developer ID signed and notarized."]) {
    assert.throws(() => Release.withMacSigningSection(`${claim}\n`, "developer-id"), /outside the generated signing section; remove that text/);
    assert.throws(() => Release.withMacSigningSection(`${unsigned}${claim}\n`, "developer-id"), /outside the generated signing section/);
  }
  Release.assertMacSigningNotes(signed, "developer-id");
  assert.throws(() => Release.assertMacSigningNotes(`${signed}All desktop builds in this release are unsigned.\n`, "developer-id"), /outside the generated signing section/);
  assert.throws(() => Release.assertMacSigningNotes(unsigned, "developer-id"), /does not match/);
  assert.throws(() => Release.assertMacSigningNotes("No section", undefined), /lack the generated macOS signing section/);
});

test("releaseNotes caps first-release merges and preserves edited draft notes", () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-notes-"));
  const git = (...args: string[]) => CP.execFileSync("git", ["-C", root, ...args], { encoding: "utf8", input: "" }).trim();
  try {
    git("init", "--initial-branch=main");
    const tree = git("mktree");
    const base = git("commit-tree", tree, "-m", "upstream");
    git("update-ref", "refs/remotes/upstream/main", base);
    git("tag", "--no-sign", "v0.1.9", base);
    git("tag", "--no-sign", "v0.1.10-nightly.20261116.4774", base);
    let head = git("commit-tree", tree, "-p", base, "-m", "internal setup");
    for (let i = 0; i < 43; i++) {
      const feature = git("commit-tree", tree, "-p", head, "-m", `feature ${i}`);
      head = git("commit-tree", tree, "-p", head, "-p", feature, "-m", `Merge feature ${i}`);
    }
    const upstream = git("commit-tree", tree, "-p", base, "-m", "upstream advance");
    git("update-ref", "refs/remotes/upstream/main", upstream);
    head = git("commit-tree", tree, "-p", head, "-p", upstream, "-m", "Merge feature upstream");
    const first = Release.releaseNotes(root, "1.0.0", head);
    const edited = `Human-edited notes\n\n${Release.macSigningSection("ad-hoc")}`;
    assert.equal(Release.releaseNotes(root, "1.0.0", head, { draftBody: edited, macSigning: "ad-hoc" }), edited);
    assert.equal((first.match(/^- Merge feature /gm) ?? []).length, 40);
    assert.doesNotMatch(first, /internal setup|nightly/);
    assert.match(first, /`v0\.1\.9`/);
    assert.ok(first.includes(`https://github.com/koreyGambill/weavewing/compare/${base}...${head}`));
    git("tag", "--no-sign", "weavewing-v1.0.0", head);
    const next = git("commit-tree", tree, "-p", head, "-m", "fix: preserve history");
    assert.match(Release.releaseNotes(root, "1.0.1", next), /Changes since weavewing-v1\.0\.0:\n\n- fix: preserve history/);
    assert.equal(Release.releaseNotes(root, "1.0.1", next, { draftBody: edited, macSigning: "developer-id" }), `Human-edited notes\n\n${Release.macSigningSection("developer-id")}`);
    const notes = Path.join(root, "notes.md");
    FS.writeFileSync(notes, "Explicit replacement");
    assert.equal(Release.releaseNotes(root, "1.0.1", next, { draftBody: "Keep", notesFile: notes }), `Explicit replacement\n\n${Release.macSigningSection(undefined)}\n`);
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});

test("release inputs reject non-stable versions and unknown or duplicate platforms", () => {
  for (const version of ["v0.1.0", "0.1.0-beta", "00.1.0", "0.1", "0.1.0+build"])
    assert.throws(() => releaseInputs(version, "linux"), /plain semver/);
  for (const version of ["1.0.0", "2.3.4", "10.0.0"])
    assert.throws(() => releaseInputs(version, "linux"), /above 0\.x/);
  for (const platforms of ["", "linux,linux", "linux,android", "linux,"])
    assert.throws(() => releaseInputs("0.1.0", platforms));
  assert.equal(releaseInputs("0.1.0", "mac,win").tag, "weavewing-v0.1.0");
  assert.equal(releaseInputs("0.12.3", "linux").version, "0.12.3");
  assert.equal(expectedAssets("0.1.0", ["linux", "win", "mac"]).length, 18);
  // Installs from before the Weave rename update from the legacy t3 copies.
  assert.deepEqual(expectedAssets("0.1.0", ["linux", "win", "mac"]).filter((name) => name.startsWith("t3-")), [
    "t3-0.1.0-darwin-arm64.tar.gz",
    "t3-0.1.0-linux-x64.tar.gz",
    "t3-0.1.0-win32-x64.zip",
  ]);
});

test("an exact existing tag refuses a release, including a draft rerun", () => {
  const tag = "weavewing-v1.0.0";
  assert.throws(() => Release.assertTagAbsent(tag, [{ ref: `refs/tags/${tag}` }]), /already exists/);
  Release.assertTagAbsent(tag, []);
  Release.assertTagAbsent(tag, [{ ref: `refs/tags/${tag}-old` }]);
});

test("the pushed-commit check refreshes a stale origin/main before deciding", () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-origin-"));
  const git = (repo: string, ...args: string[]) => CP.execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", input: "" }).trim();
  try {
    const remote = Path.join(root, "remote");
    const local = Path.join(root, "local");
    FS.mkdirSync(remote);
    git(remote, "init", "--initial-branch=main");
    const tree = git(remote, "mktree");
    const base = git(remote, "commit-tree", tree, "-m", "base");
    git(remote, "update-ref", "refs/heads/main", base);
    git(root, "clone", remote, local);
    const next = git(remote, "commit-tree", tree, "-p", base, "-m", "newly pushed");
    git(remote, "update-ref", "refs/heads/main", next);
    assert.equal(git(local, "rev-parse", "refs/remotes/origin/main"), base);
    Release.assertPushedCommit(local, next);
    assert.equal(git(local, "rev-parse", "refs/remotes/origin/main"), next);
    git(remote, "update-ref", "refs/heads/main", base);
    assert.throws(() => Release.assertPushedCommit(local, next));
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});

test("Mac preflight refuses missing managed Node with an install hint", () => {
  const home = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-mac-tools-"));
  try {
    const bin = Path.join(home, ".local/share/vite-plus/bin");
    FS.mkdirSync(bin, { recursive: true });
    for (const name of ["vp", "cargo", "rustup", "xcrun"])
      FS.writeFileSync(Path.join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const result = CP.spawnSync("/bin/sh", ["-c", Release.macPreflight("26.13.1")], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /vp env install 26\.13\.1/);
    assert.match(result.stderr, /js_runtime\/node\/26\.13\.1\/bin\/node/);
    const managed = Path.join(home, ".local/share/vite-plus/js_runtime/node/26.13.1/bin");
    FS.mkdirSync(managed, { recursive: true });
    FS.writeFileSync(Path.join(managed, "node"), "#!/bin/sh\necho v26.13.1\n", { mode: 0o755 });
    FS.writeFileSync(Path.join(bin, "node"), "#!/bin/sh\necho v26.7.0\n", { mode: 0o755 });
    FS.writeFileSync(Path.join(bin, "uname"), "#!/bin/sh\necho arm64\n", { mode: 0o755 });
    const installed = CP.spawnSync("/bin/sh", ["-c", Release.macPreflight("26.13.1")], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" });
    assert.equal(installed.status, 0, installed.stderr);
    assert.match(installed.stdout, /\.local\/share\/vite-plus\/js_runtime\/node\/26\.13\.1/);
  } finally {
    FS.rmSync(home, { recursive: true });
  }
});

test("Mac job startup removes only runs whose build process has exited and reports runs without a marker", () => {
  const home = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-mac-cleanup-"));
  try {
    const base = Path.join(home, "weavewing-release");
    const run = (name: string, marker?: string) => {
      FS.mkdirSync(Path.join(base, name), { recursive: true });
      FS.writeFileSync(Path.join(base, name, "AuthKey.p8"), "old signing material");
      if (marker !== undefined) FS.writeFileSync(Path.join(base, name, "build.pid"), marker);
      const old = new Date(Date.UTC(2026, 0, 1));
      FS.utimesSync(Path.join(base, name), old, old);
    };
    run("run-killed", String(CP.spawnSync("true").pid));
    run("run-building", String(process.pid));
    run("run-unmarked");
    run("run-empty-marker", "");
    run("run-bad-marker", "12; rm -rf /");
    FS.mkdirSync(Path.join(base, "keep"));
    const result = CP.spawnSync("/bin/sh", ["-c", Release.macStartup("run-current")], { env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.equal(FS.existsSync(Path.join(base, "run-killed")), false);
    for (const name of ["run-building", "run-unmarked", "run-empty-marker", "run-bad-marker"])
      assert.equal(FS.existsSync(Path.join(base, name, "AuthKey.p8")), true, `${name} may still hold credentials`);
    for (const name of ["run-unmarked", "run-empty-marker", "run-bad-marker"])
      assert.match(result.stderr, new RegExp(`${Path.join(base, name)} has no build PID marker; remove it by hand`));
    assert.doesNotMatch(result.stderr, /run-building/);
    assert.equal(FS.existsSync(Path.join(base, "run-current/source")), true);
    assert.equal(FS.existsSync(Path.join(base, "keep")), true);
    run("run-killed-under-lock", String(CP.spawnSync("true").pid));
    FS.mkdirSync(Path.join(base, "signing.lock"));
    const locked = CP.spawnSync("/bin/sh", ["-c", Release.macStartup("run-next")], { env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(locked.status, 0);
    assert.equal(FS.existsSync(Path.join(base, "run-killed-under-lock/AuthKey.p8")), true, "a signer may outlive its build marker while the lock is held");
    assert.match(locked.stderr, /signing\.lock is held; leaving earlier runs in place/);
  } finally {
    FS.rmSync(home, { recursive: true });
  }
});

test("Mac job cleanup removes only its own inactive workspace", () => {
  const home = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-mac-cleanup-"));
  try {
    const root = Path.join(home, "weavewing-release", "run-current");
    const other = Path.join(home, "weavewing-release", "run-other");
    FS.mkdirSync(Path.join(root, "source"), { recursive: true });
    FS.mkdirSync(other);
    const marker = Path.join(root, "build.pid");
    const cleanup = () => CP.spawnSync("/bin/sh", ["-c", Release.macCleanup("run-current")], { env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    FS.writeFileSync(marker, String(process.pid));
    assert.equal(cleanup().status, 1);
    assert.equal(FS.existsSync(Path.join(root, "source")), true);
    FS.writeFileSync(marker, String(CP.spawnSync("true").pid));
    assert.equal(cleanup().status, 0);
    assert.equal(FS.existsSync(root), false);
    assert.equal(FS.existsSync(other), true);
    assert.equal(cleanup().status, 0);
  } finally {
    FS.rmSync(home, { recursive: true });
  }
});

test("a failed Mac source transfer stops an idle archive and removes the remote workspace", () => {
  const home = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-mac-transfer-"));
  try {
    const archiveState = Path.join(home, "archive-state");
    FS.writeFileSync(Path.join(home, "git"), String.raw`#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
process.once("SIGTERM", () => {
  writeFileSync(process.env.ARCHIVE_STATE, "stopped");
  process.exit(0);
});
process.stdout.write("archive\n");
setTimeout(() => writeFileSync(process.env.ARCHIVE_STATE, "stalled"), 2500);
`, { mode: 0o755 });
    FS.writeFileSync(Path.join(home, "ssh"), `#!/bin/sh
for remote do :; done
case "$remote" in
  "sh -s") exec /bin/sh -s ;;
  *"tar -x"*) IFS= read -r header; test "$header" = archive || exit 24; exit 23 ;;
  *) exec /bin/sh -c "$remote" ;;
esac
`, { mode: 0o755 });
    FS.writeFileSync(Path.join(home, "scp"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const result = CP.spawnSync(process.execPath, [
      Path.join(import.meta.dirname, "release-mac.ts"),
      "--worktree", home, "--commit", "a".repeat(40), "--version", "0.1.0", "--run", "run-transfer",
      "--evidence", Path.join(home, "evidence"), "--assets", Path.join(home, "stage/assets"), "--host", "probe-host",
    ], {
      env: { HOME: home, PATH: `${home}:${Path.dirname(process.execPath)}:/usr/bin:/bin`, ARCHIVE_STATE: archiveState },
      encoding: "utf8",
      timeout: 8000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Source transfer exited 23/);
    assert.equal(FS.readFileSync(archiveState, "utf8"), "stopped");
    assert.equal(FS.existsSync(Path.join(home, "weavewing-release/run-transfer")), false);
  } finally {
    FS.rmSync(home, { recursive: true });
  }
});

test("the remote Mac helper discards source and scratch after a broken payload", () => {
  const home = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-mac-payload-"));
  try {
    const root = Path.join(home, "weavewing-release", "run-current");
    const source = Path.join(root, "source");
    const scratch = Path.join(root, "tmp");
    FS.mkdirSync(Path.join(source, "node_modules"), { recursive: true });
    FS.mkdirSync(scratch);
    FS.writeFileSync(Path.join(root, "mac-proof.json"), "fixture evidence");
    const build = Path.join(import.meta.dirname, "release-mac-build.ts");
    const result = CP.spawnSync(process.execPath, [build, "run-current"], {
      cwd: source, env: { HOME: home, PATH: "/usr/bin:/bin" }, input: "{", encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SyntaxError/);
    assert.equal(FS.existsSync(source), false);
    assert.equal(FS.existsSync(scratch), false);
    assert.equal(FS.readFileSync(Path.join(root, "mac-proof.json"), "utf8"), "fixture evidence");
  } finally {
    FS.rmSync(home, { recursive: true });
  }
});

test("promotion checksums reject missing assets, duplicates and modified bytes", async () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-checksums-"));
  try {
    FS.writeFileSync(Path.join(root, "app.zip"), "release bytes");
    const line = `${Crypto.createHash("sha256").update("release bytes").digest("hex")}  app.zip\n`;
    let loopTurned = false;
    setImmediate(() => (loopTurned = true));
    await verifyChecksums(root, ["app.zip"], line);
    assert.equal(loopTurned, true, "hashing must not block the event loop that holds the SDK's connections");
    await assert.rejects(verifyChecksums(root, ["app.zip", "missing.dmg"], line));
    await assert.rejects(verifyChecksums(root, ["app.zip"], line + line));
    FS.writeFileSync(Path.join(root, "app.zip"), "tampered");
    await assert.rejects(verifyChecksums(root, ["app.zip"], line), /Checksum mismatch/);
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});

test("three-platform evidence retains manifests and hashes without packaged builds", async () => {
  using root = FS.mkdtempDisposableSync(Path.join(OS.tmpdir(), "weavewing-retention-"));
  const evidence = Path.join(root.path, "evidence");
  const dir = Path.join(root.path, "stage");
  FS.mkdirSync(dir);
  const names = expectedAssets("0.1.0", Release.PLATFORMS);
  for (const name of names) FS.writeFileSync(Path.join(dir, name), name);
  await Release.recordReleaseInventory(dir, evidence, names);
  assert.deepEqual(FS.readdirSync(evidence).sort(), ["artifacts.json", "assets"]);
  assert.deepEqual(FS.readdirSync(Path.join(evidence, "assets")).sort(),
    ["SHA256SUMS", "latest-linux.yml", "latest-mac.yml", "latest.yml", "release-metadata.json"]);
  assert.deepEqual(JSON.parse(FS.readFileSync(Path.join(evidence, "artifacts.json"), "utf8")),
    await Release.assetInventory(dir, [...names, "SHA256SUMS"]));
  await verifyChecksums(dir, names, FS.readFileSync(Path.join(evidence, "assets/SHA256SUMS"), "utf8"));
});

test("a draft's upload counts only when GitHub reports the checksum of every built file", async () => {
  using work = FS.mkdtempDisposableSync(Path.join(OS.tmpdir(), "weavewing-uploaded-"));
  const digest = (text: string) => `sha256:${Crypto.createHash("sha256").update(text).digest("hex")}`;
  FS.writeFileSync(Path.join(work.path, "a.deb"), "a");
  FS.writeFileSync(Path.join(work.path, "b.exe"), "b");
  const a = { name: "a.deb", digest: digest("a") };
  await Release.assertUploaded(work.path, ["a.deb", "b.exe"], [a, { name: "b.exe", digest: digest("b") }]);
  await assert.rejects(Release.assertUploaded(work.path, ["a.deb", "b.exe"], [a, { name: "b.exe", digest: digest("cut off") }]), /b\.exe differs/);
  await assert.rejects(Release.assertUploaded(work.path, ["a.deb", "b.exe"], [a, { name: "b.exe", digest: null }]), /no digest/);
  await assert.rejects(Release.assertUploaded(work.path, ["a.deb", "b.exe"], [a]), /no digest/);
});

test("only the Linux app stays for the keyboard check, and only it goes with the promotion", () => {
  using work = FS.mkdtempDisposableSync(Path.join(OS.tmpdir(), "weavewing-kept-"));
  const [assets, evidence] = ["assets", "evidence"].map((name) => Path.join(work.path, name)) as [string, string];
  FS.mkdirSync(assets);
  FS.mkdirSync(evidence);
  assert.equal(Release.keepAppImage(assets, evidence, "0.2.0"), undefined, "a draft without a Linux build");
  const name = "Weavewing-0.2.0-x86_64.AppImage";
  FS.writeFileSync(Path.join(assets, name), "app");
  FS.writeFileSync(Path.join(assets, "Weavewing-0.2.0-amd64.deb"), "deb");
  const kept = Release.keepAppImage(assets, evidence, "0.2.0")!;
  assert.deepEqual(FS.readdirSync(Path.dirname(kept)), [name]);
  assert.equal(FS.statSync(kept).mode & 0o111, 0o111, "it can be started");
  FS.rmSync(assets, { recursive: true });
  assert.equal(FS.readFileSync(kept, "utf8"), "app", "it outlives the build");
  FS.writeFileSync(Path.join(evidence, "release.json"), "{}");
  assert.equal(Release.dropAppImage(evidence, "0.3.0"), false, "another version's promotion");
  assert.equal(Release.dropAppImage(evidence, "0.2.0"), true);
  assert.deepEqual(FS.readdirSync(evidence), ["release.json"]);
  assert.equal(Release.dropAppImage(evidence, "0.2.0"), false, "already gone");
  assert.equal(Release.dropAppImage(Path.join(work.path, "gone"), "0.2.0"), false, "the whole folder is gone");
});

test("a new draft removes the Linux apps of older drafts of its channel, except the one promoted last", () => {
  using work = FS.mkdtempDisposableSync(Path.join(OS.tmpdir(), "weavewing-older-"));
  const run = (id: string) => Path.join(work.path, `run-${id}`);
  const app = (id: string, version: string) => Path.join(run(id), "keyboard-check", `Weavewing-${version}-x86_64.AppImage`);
  const draft = (id: string, version: string, channel?: string) => {
    FS.mkdirSync(Path.join(run(id), "keyboard-check"), { recursive: true });
    FS.writeFileSync(Path.join(run(id), "release.json"), JSON.stringify({ tag: `${Release.TAG_PREFIX}${version}`, ...(channel ? { channel } : {}) }));
    FS.writeFileSync(app(id, version), "app");
  };
  const promotion = (id: string, of: string, at: number) => {
    FS.mkdirSync(run(id));
    const file = Path.join(run(id), "published.json");
    FS.writeFileSync(file, JSON.stringify({ channel: "test", draftEvidence: run(of) }));
    FS.utimesSync(file, at, at);
  };
  draft("a1", "0.2.0-nightly.20261201.1", "test");
  draft("a2", "0.2.0-nightly.20261202.1", "test");
  draft("a3", "0.2.0-nightly.20261203.1", "test");
  draft("b1", "0.2.0");
  draft("c1", "0.2.0-nightly.20261204.1", "test");
  promotion("d1", "a1", 1_000);
  promotion("d2", "a2", 2_000);
  FS.mkdirSync(Path.join(work.path, "mine"));
  assert.deepEqual(Release.dropOlderAppImages(run("c1"), "test").sort(), [run("a1"), run("a3")]);
  assert.equal(FS.existsSync(app("a2", "0.2.0-nightly.20261202.1")), true, "its promotion may still be at it");
  assert.equal(FS.existsSync(app("b1", "0.2.0")), true, "another channel");
  assert.equal(FS.existsSync(app("c1", "0.2.0-nightly.20261204.1")), true, "the new draft itself");
  assert.equal(FS.existsSync(Path.join(run("a3"), "release.json")), true, "the evidence stays");
  assert.deepEqual(Release.dropOlderAppImages(run("c1"), "test"), [], "already gone");
  assert.deepEqual(Release.dropOlderAppImages(Path.join(work.path, "mine"), "test"), [], "evidence kept elsewhere");
});

test("a promotion never removes a Linux app through a link", () => {
  using work = FS.mkdtempDisposableSync(Path.join(OS.tmpdir(), "weavewing-linked-"));
  const [evidence, elsewhere] = ["evidence", "elsewhere"].map((name) => Path.join(work.path, name)) as [string, string];
  FS.mkdirSync(evidence);
  FS.mkdirSync(elsewhere);
  const theirs = Path.join(elsewhere, "Weavewing-0.2.0-x86_64.AppImage");
  FS.writeFileSync(theirs, "app");
  FS.symlinkSync(elsewhere, Path.join(evidence, "keyboard-check"));
  assert.throws(() => Release.dropAppImage(evidence, "0.2.0"), /through a link/);
  FS.unlinkSync(Path.join(evidence, "keyboard-check"));
  FS.mkdirSync(Path.join(evidence, "keyboard-check"));
  FS.symlinkSync(theirs, Path.join(evidence, "keyboard-check", Path.basename(theirs)));
  assert.throws(() => Release.dropAppImage(evidence, "0.2.0"), /through a link/);
  assert.equal(FS.readFileSync(theirs, "utf8"), "app");
});

test("promotion enforces channel CI policy and commit-bound checksums", async () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-promote-"));
  try {
    const local = Path.join(root, "draft");
    const downloaded = Path.join(root, "downloaded");
    FS.mkdirSync(Path.join(local, "assets"), { recursive: true });
    FS.mkdirSync(downloaded);
    const sums = (bytes: string) => `${Crypto.createHash("sha256").update(bytes).digest("hex")}  app.zip\n`;
    FS.writeFileSync(Path.join(local, "release.json"), JSON.stringify({ repository: "koreyGambill/weavewing", tag: "weavewing-v1.0.0", target: "abc123", ci: "passed", draft: true }));
    FS.writeFileSync(Path.join(downloaded, "app.zip"), "original");
    await Release.recordReleaseInventory(downloaded, local, ["app.zip"]);
    assert.deepEqual(FS.readdirSync(Path.join(local, "assets")), ["SHA256SUMS"]);
    FS.writeFileSync(Path.join(downloaded, "app.zip"), "replaced");
    FS.writeFileSync(Path.join(downloaded, "SHA256SUMS"), sums("replaced"));
    await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123"), /Checksum|SHA256SUMS/);
    FS.writeFileSync(Path.join(local, "assets/SHA256SUMS"), sums("replaced"));
    await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123"), /inventory/);
    FS.writeFileSync(Path.join(local, "assets/SHA256SUMS"), sums("original"));
    FS.writeFileSync(Path.join(downloaded, "app.zip"), "original");
    FS.writeFileSync(Path.join(downloaded, "SHA256SUMS"), sums("original"));
    await Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123");
    await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "wrong-sha"), /evidence/);
    FS.writeFileSync(Path.join(local, "release.json"), JSON.stringify({ repository: "koreyGambill/weavewing", tag: "weavewing-v1.0.0", target: "abc123", ci: "skipped: build-only plan", draft: true }));
    await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123"), /CI-verified/);
    const writeEvidence = (channel: string, ci: string) => FS.writeFileSync(Path.join(local, "release.json"), JSON.stringify({ repository: "koreyGambill/weavewing", tag: "weavewing-v1.0.0", target: "abc123", channel, ci, draft: true }));
    writeEvidence("test", "smoke: test channel");
    await Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123", "test");
    await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123", "stable"), /evidence/);
    writeEvidence("stable", "smoke: test channel");
    await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123", "stable"), /CI-verified/);
    writeEvidence("test", "passed");
    await Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123", "test");
    await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123", "stable"), /evidence/);
    for (const ci of ["skipped: build-only plan", "smoke: stable channel", "smoke: nightly channel", "failed"]) {
      writeEvidence("test", ci);
      await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123", "test"), /CI-verified/);
    }
    writeEvidence("stable", "passed");
    await assert.rejects(Release.verifyPromotionAssets(downloaded, ["app.zip"], local, "weavewing-v1.0.0", "abc123", "stable", { appleSigningConfigured: true }), /not a proven Developer ID build/);
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});

test("stable promotion with Apple signing configured needs a Developer ID receipt for the uploaded Mac bytes", async () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-promote-mac-"));
  try {
    const receipts = Path.join(root, "receipts");
    const names = Release.macSignedAssets("1.0.0");
    const draft = async (name: string, bytes: string, signed: boolean, channel = "stable") => {
      const evidence = await macBuild(root, name, bytes, signed, "1.0.0");
      await Release.recordMacSigning(Path.join(evidence, "mac-proof.json"), Path.join(evidence, "assets"), "1.0.0", receipts);
      const inventory = await Release.assetInventory(Path.join(evidence, "assets"), names);
      FS.writeFileSync(Path.join(evidence, "assets/SHA256SUMS"), inventory.map((asset) => `${asset.sha256}  ${asset.name}\n`).join(""));
      FS.writeFileSync(Path.join(evidence, "artifacts.json"), JSON.stringify(await Release.assetInventory(Path.join(evidence, "assets"), [...names, "SHA256SUMS"])));
      FS.writeFileSync(Path.join(evidence, "release.json"), JSON.stringify({ repository: "koreyGambill/weavewing", tag: "weavewing-v1.0.0", target: "abc123", channel, ci: "passed", draft: true }));
      return evidence;
    };
    const promote = (evidence: string, options: { appleSigningConfigured?: boolean }, channel: "stable" | "test" = "stable") =>
      Release.verifyPromotionAssets(Path.join(evidence, "assets"), names, evidence, "weavewing-v1.0.0", "abc123", channel, { ...options, receipts });
    const adHoc = await draft("ad-hoc", "ad-hoc", false);
    await assert.rejects(promote(adHoc, { appleSigningConfigured: true }), /not a proven Developer ID build/);
    assert.equal(await promote(adHoc, {}), "ad-hoc");
    assert.equal(await promote(await draft("ad-hoc-test", "ad-hoc test", false, "test"), { appleSigningConfigured: true }, "test"), "ad-hoc");
    assert.equal(await promote(await draft("signed", "signed", true), { appleSigningConfigured: true }), "developer-id");
    const unrecorded = await draft("unrecorded", "unrecorded", true);
    FS.rmSync(receipts, { recursive: true });
    await assert.rejects(promote(unrecorded, {}), /No Mac build receipt/);
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});

async function macBuild(root: string, name: string, bytes: string, signed: boolean, version = "0.1.0") {
  const dir = Path.join(root, name);
  FS.mkdirSync(Path.join(dir, "assets"), { recursive: true });
  for (const asset of Release.macSignedAssets(version)) FS.writeFileSync(Path.join(dir, "assets", asset), `${bytes} ${asset}`);
  const proof = { signed, ...(signed ? { developerId: { failures: [] } } : {}), assets: await Release.macAssetDigests(Path.join(dir, "assets"), Release.macSignedAssets(version)) };
  FS.writeFileSync(Path.join(dir, "mac-proof.json"), JSON.stringify(proof));
  return dir;
}

test("a draft's macOS signing comes from a receipt for its exact Mac asset bytes, wherever those assets were built", async () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-mac-receipts-"));
  try {
    const receipts = Path.join(root, "receipts");
    const names = Release.expectedAssets("0.1.0", ["linux", "mac"]);
    const signed = await macBuild(root, "signed-run", "signed", true);
    assert.equal(await Release.recordMacSigning(Path.join(signed, "mac-proof.json"), Path.join(signed, "assets"), "0.1.0", receipts), "developer-id");
    for (const name of FS.readdirSync(receipts)) assert.equal(FS.statSync(Path.join(receipts, name)).mode & 0o777, 0o600);
    // A Linux-only rerun carries the signed Mac assets forward from the draft.
    assert.equal(await Release.draftMacSigning(Path.join(signed, "assets"), names, receipts), "developer-id");
    // Reused evidence whose Mac assets were replaced with an ad-hoc build keeps the old proof but not its result.
    const adHoc = await macBuild(root, "ad-hoc-run", "ad-hoc", false);
    FS.copyFileSync(Path.join(signed, "mac-proof.json"), Path.join(adHoc, "mac-proof.json"));
    await assert.rejects(Release.draftMacSigning(Path.join(adHoc, "assets"), names, receipts), /No Mac build receipt/);
    await assert.rejects(Release.recordMacSigning(Path.join(adHoc, "mac-proof.json"), Path.join(adHoc, "assets"), "0.1.0", receipts), /does not cover/);
    const proven = await macBuild(root, "ad-hoc-proven", "ad-hoc", false);
    assert.equal(await Release.recordMacSigning(Path.join(proven, "mac-proof.json"), Path.join(proven, "assets"), "0.1.0", receipts), "ad-hoc");
    assert.equal(await Release.draftMacSigning(Path.join(adHoc, "assets"), names, receipts), "ad-hoc");
    assert.equal(await Release.draftMacSigning(Path.join(adHoc, "assets"), Release.expectedAssets("0.1.0", ["linux"]), receipts), undefined);
    const unproven = await macBuild(root, "unproven", "unproven", true);
    FS.writeFileSync(Path.join(unproven, "mac-proof.json"), JSON.stringify({ signed: true, developerId: { failures: ["no ticket"] }, assets: await Release.macAssetDigests(Path.join(unproven, "assets"), names) }));
    await assert.rejects(Release.recordMacSigning(Path.join(unproven, "mac-proof.json"), Path.join(unproven, "assets"), "0.1.0", receipts), /unproven Developer ID/);
    FS.rmSync(Path.join(unproven, "mac-proof.json"));
    await assert.rejects(Release.recordMacSigning(Path.join(unproven, "mac-proof.json"), Path.join(unproven, "assets"), "0.1.0", receipts), /ENOENT/);
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});

test("the Mac build host comes from configuration and must be a plain SSH destination", () => {
  assert.throws(() => Release.macHost(undefined), /WEAVEWING_MAC_HOST --variable/);
  assert.throws(() => Release.macHost(""), /WEAVEWING_MAC_HOST --variable/);
  for (const value of ["-oProxyCommand=sh", "host name", "host;rm", "@mac-builder", "builder@", "a@b@c", "builder@-oProxyCommand=sh"]) assert.throws(() => Release.macHost(value), /SSH host/);
  assert.equal(Release.macHost("builder@mac-builder.local"), "builder@mac-builder.local");
});

test("bundle boundary rejects baked analytics, OTLP endpoints, wrapped tracing defaults and upstream resources", () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-bundle-"));
  try {
    for (const dir of ["apps/server/dist", "apps/web/dist", "apps/desktop/dist-electron"]) {
      FS.mkdirSync(Path.join(root, dir), { recursive: true });
      FS.writeFileSync(Path.join(root, dir, "main.js"), 'const repository="koreyGambill/weavewing";');
    }
    assertCleanBundle(root);
    const probes = ["pk_live_abc123", "https://relay.t3.codes", "https://api.axiom.co/v1/traces", "__WEAVE_BUILD_RELAY_CLIENT_OTLP_TRACES_TOKEN__", 'tracesUrl:readBuildTimeValue("https://telemetry.example/traces")', 'tracesToken:h(`arbitrary-token`)', "analyticsEnabled: true", "phc_XOWci4oZP4VvLiEyrFqkFjP4CZn55mjYYBMREK5Wd6m", "https://us.i.posthog.com", "https://ingest.t3.codes", 'endpoint="https://collector.example/v1/traces"', 'endpoint="http://collector.example:4318"', 'tracesToken:f(g("t0k3n"))', '"tracesToken":f({value:"t0k3n"})', 'tracesUrl:f(g("https://collector.example"))', 'enabled:Boolean("WEAVE_TELEMETRY_ENABLED").pipe(withDefault(true))', 'enabled:B("WEAVE_TELEMETRY_ENABLED").pipe(D(!0))', 'enabled:withDefault(Boolean("WEAVE_TELEMETRY_ENABLED"),!0)', 'env.WEAVE_TELEMETRY_ENABLED ?? "true"', 'env["WEAVE_TELEMETRY_ENABLED"]||!0'];
    for (const value of probes) {
      FS.writeFileSync(Path.join(root, "apps/server/dist/main.js"), value);
      assert.throws(() => assertCleanBundle(root), value);
    }
    FS.writeFileSync(Path.join(root, "apps/server/dist/main.js"), 'tracesToken:f(g("")),tracesUrl:f(""),enabled:Boolean("WEAVE_TELEMETRY_ENABLED").pipe(withDefault(false))');
    assertCleanBundle(root);
    const upstream = [
      "https://app.t3.codes/pair",
      'url="https://app.t3.codes/connect"',
      'url="https://app.t3.codes"+"/connect"',
      "https://clerk.t3.codes",
      "app.t3.codes",
      'href:"https://github.com/pingdotgg/t3code/issues"',
      "fetch(`https://raw.githubusercontent.com/pingdotgg/t3code/main/PLAYBOOK.md`)",
      'repository:"pingdotgg/t3code"',
    ];
    for (const value of upstream) {
      FS.writeFileSync(Path.join(root, "apps/web/dist/main.js"), value);
      assert.throws(() => assertCleanBundle(root), /Upstream resource/, value);
    }
    // The quoted origin passes on its own; a runtime join such as new URL(path, origin) is not caught.
    FS.writeFileSync(Path.join(root, "apps/web/dist/main.js"), 'v1=`https://app.t3.codes`,o="https://nightly.app.t3.codes",l="Remote: phones, other computers, app.t3.codes",d="the website (app.t3.codes), the",c="Portions by pingdotgg contributors"');
    FS.writeFileSync(Path.join(root, "apps/web/dist/third-party-licenses.json"), '[{"name":"weave","sourceUrl":"https://github.com/pingdotgg/t3code","notice":"Copyright (c) 2025 T3 Tools Inc."}]');
    assertCleanBundle(root);
    FS.mkdirSync(Path.join(root, "apps/web/dist/assets"));
    FS.writeFileSync(Path.join(root, "apps/web/dist/assets/third-party-licenses.json"), '[{"sourceUrl":"https://github.com/pingdotgg/t3code"}]');
    assert.throws(() => assertCleanBundle(root), /Upstream resource/);
    FS.rmSync(Path.join(root, "apps/web/dist/assets"), { recursive: true });
    FS.writeFileSync(Path.join(root, "apps/web/dist/third-party-licenses.json"), '[{"homepage":"https://clerk.t3.codes"}]');
    assert.throws(() => assertCleanBundle(root), /Upstream resource/);
    FS.rmSync(Path.join(root, "apps/web/dist/third-party-licenses.json"));
    const env = buildEnvironment("/usr/bin", "/home/build", "/tmp/build");
    assert.equal(env.WEAVE_DESKTOP_UPDATE_REPOSITORY, "koreyGambill/weavewing");
    assert.equal(env.WEAVE_CLERK_PUBLISHABLE_KEY, undefined);
    assert.equal(env.WEAVE_RELAY_CLIENT_OTLP_TRACES_TOKEN, undefined);
    assert.equal(env.GITHUB_REPOSITORY, undefined);
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});


test("test releases require the nightly format and retain the 0.x guard", () => {
  const version = "0.2.0-nightly.20261117.1";
  assert.equal(releaseInputs(version, "linux", "test").tag, `weavewing-v${version}`);
  assert.equal(releaseInputs("0.1.0", "linux").channel, "stable");
  for (const value of ["0.2.0", "0.2.0-test.20261117.1", "0.2.0-nightly.2026117.1", "0.2.0-nightly.20261117.01", "0.2.0-nightly.20261117.1+build"])
    assert.throws(() => releaseInputs(value, "linux", "test"), /nightly/);
  assert.throws(() => releaseInputs(version, "linux", "stable"), /plain semver/);
  assert.throws(() => releaseInputs("0.1.0", "linux", "nightly"), /channel/);
  for (const value of ["1.0.0-nightly.20261117.1", "2.3.4-nightly.20261117.1"])
    assert.throws(() => releaseInputs(value, "linux", "test"), /above 0\.x/);
});

test("channel feeds and GitHub flags agree for draft and promotion", () => {
  for (const channel of ["stable", "test"] as const) {
    const feed = channel === "test" ? "nightly" : "latest";
    const names = expectedAssets("0.2.0-nightly.20261117.1", ["linux", "win", "mac"], channel);
    assert.deepEqual(names.filter((name) => name.endsWith(".yml")), [`${feed}-linux.yml`, `${feed}-mac.yml`, `${feed}.yml`]);
    assert.equal(buildEnvironment("/bin", "/build", "/tmp", channel).WEAVE_DESKTOP_CHANNEL, feed);
    assert.deepEqual(Release.releaseFlags(channel, "draft"), channel === "test" ? ["--prerelease", "--latest=false"] : ["--prerelease=false", "--latest=false"]);
    assert.deepEqual(Release.releaseFlags(channel, "promote"), channel === "test" ? ["--prerelease", "--latest=false"] : ["--prerelease=false", "--latest"]);
  }
});

test("test AppImage normalization rewrites the nightly feed", () => {
  const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "weavewing-nightly-"));
  try {
    FS.writeFileSync(Path.join(root, "Weave-Nightly-x86_64.AppImage"), "image");
    FS.writeFileSync(Path.join(root, "nightly-linux.yml"), "path: Weave-Nightly-x86_64.AppImage\n");
    Release.normalizeArtifacts(root, "linux", "0.2.0-nightly.20261117.1", "test");
    assert.match(FS.readFileSync(Path.join(root, "nightly-linux.yml"), "utf8"), /Weavewing-0\.2\.0-nightly\.20261117\.1-x86_64\.AppImage/);
  } finally {
    FS.rmSync(root, { recursive: true });
  }
});


test("fork nightly tags keep their release version", () => {
  assert.equal(releaseVersionFromTag("weavewing-v0.2.0-nightly.20261117.1"), "0.2.0-nightly.20261117.1");
  assert.equal(releaseVersionFromTag("v0.2.0-nightly.20261117.1"), undefined);
});
