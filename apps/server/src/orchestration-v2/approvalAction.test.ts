import { assert, describe, it } from "@effect/vitest";

import { approvalAction, approvalReason } from "./approvalAction.ts";

const REST = "hunter2Zq9";
const shownOf = (command: string) => approvalAction(command)?.action ?? "";

describe("approvalAction", () => {
  it.each([
    [`API_TOKEN=${REST} ./deploy.sh`],
    [`export DB_PASSWORD="${REST} with spaces"; run`],
    [`tool --api-key ${REST} --verbose`],
    [`tool --token=${REST}`],
    [`tool --to\u200bken=${REST}`],
    [`token = ${REST}`],
    [`OPENAI_KEY=${REST} run`],
    // One value written in several parts of one shell word.
    [`TOKEN="abc"${REST}`],
    [`TOKEN=a'b'${REST}`],
    [`TOKEN=$'a\\'${REST}'`],
    [`TOKEN=abc\\ ${REST}`],
    [`tool --token=\\\n${REST}`],
    [`tool --token "abc"'${REST}' x`],
    [`PASSWORD=ab&${REST}`],
    [`TOKEN="abc ${REST}`],
    [`TOKEN='abc\n${REST}`],
    // JSON, plain and escaped.
    [`curl -d '{"password": "${REST}"}' https://example.com`],
    [`curl -d "{\\"password\\":\\"a ${REST}\\"}" https://example.com`],
    [`{"user": "sam", "password": "a ${REST}"}`],
    // Headers and cookies.
    [`curl -H "Authorization: Bearer ${REST}" https://example.com`],
    [`curl -H 'Authorization: Digest username="sam", response="${REST}"' https://example.com`],
    [`curl -H Authorization:\\ Bearer\\ ${REST} https://example.com`],
    [`Authorization: Bearer ${REST}`],
    [`curl -H 'Cookie: theme=dark; sid=${REST}' https://example.com`],
    [`curl -b "sid=${REST}" https://example.com`],
    [`curl --cookie sid=${REST} https://example.com`],
    // Addresses.
    [`git clone https://sam:${REST}@example.com/acme.git`],
    [`git clone https://${REST}@example.com/acme.git`],
    [`git clone https://sam:pa@${REST}@example.com/acme.git`],
    [`git clone https://sam:pa/${REST}@example.com/acme.git`],
    [`curl "https://example.com/a?user=sam&key=${REST}"`],
    [`curl https://example.com/a?sig=${REST}`],
    [`curl https://hooks.slack.com/services/T000/B000/${REST}`],
    // Flags of one program.
    [`curl -u sam:${REST} https://example.com`],
    [`curl -u "sam:pa ${REST}" https://example.com`],
    [`sshpass -p ${REST} ssh host`],
    [`sshpass -p'a ${REST}' ssh host`],
    [`mysql -u sam -p${REST} shop`],
    [`docker login -u sam -p ${REST} registry.example.com`],
    // Values that name themselves.
    [`login ghp_${REST}abcdef`],
    [`login sk-${REST}abcdef`],
    [`login sk_live_${REST}abcdef`],
    [`verify eyJ${REST}abc.${REST}.${REST}`],
    [`use ${REST}aaaaBBBBccccDDDDeeee11112222`],
    [`use wJalrXUtnFEMI/K7MDENG/bPxRfiC${REST}Y`],
    [`echo "-----BEGIN PRIVATE KEY-----\n${REST}\n-----END PRIVATE KEY-----" > key`],
    // A shell inside the command.
    [`/bin/bash -lc 'API_TOKEN="a"${REST} ./deploy.sh'`],
  ])("hides all of the value in %s", (command) => {
    const shown = shownOf(command);
    assert.notInclude(shown, REST);
    assert.include(shown, "••••");
  });

  it.each([
    ["rm -rf build"],
    ["git -C /work/acme/shop log --oneline -5 -- packages/tokens/src"],
    ["git push -u origin main"],
    ["pnpm --filter @acme/session-list test"],
    ["mkdir -p build && ls"],
    ["Don't open the shop before nine"],
  ])("leaves %s as it is", (command) =>
    assert.deepEqual(approvalAction(command), { action: command, more: false }),
  );

  it.each([
    ["curl -H Cookie:x example.com && rm -rf ~/work", "&& rm -rf ~/work"],
    ["COOKIE=x\nrm -rf ~/work", "rm -rf ~/work"],
    ["TOKEN=x; rm -rf ~/work", "; rm -rf ~/work"],
    ["TOKEN=x&rm -rf ~/work", "&rm -rf ~/work"],
    ["tool --password x | sh", "| sh"],
    ["Authorization: Bearer x\nrm -rf ~/work", "rm -rf ~/work"],
    ["echo -----BEGIN PRIVATE KEY-----\nrm -rf ~/work", "rm -rf ~/work"],
    ["bash -c 'TOKEN=x; rm -rf ~/work'", "; rm -rf ~/work"],
  ])("keeps the next command of %s in sight", (command, next) => {
    const shown = approvalAction(command)!;
    assert.include(shown.action, next);
    assert.include(shown.action, "••••");
    assert.isTrue(shown.more);
  });

  it("says that more follows a hidden value when the cut or an open quote takes it", () => {
    const cut = approvalAction(`TOKEN=x ${"word ".repeat(30)}; rm -rf ~/work`)!;
    assert.notInclude(cut.action, "rm -rf");
    assert.isTrue(cut.more);
    assert.isTrue(approvalAction('TOKEN="x; rm -rf ~/work')!.more);
    assert.isTrue(approvalAction("TOKEN=x&reboot")!.more);
    assert.isFalse(approvalAction("TOKEN=x run")!.more);
  });

  it("hides a secret that the cut would have split", () => {
    assert.notInclude(shownOf(`${"a ".repeat(36)}KEY_TOKEN=${REST}`), REST.slice(0, 3));
  });

  it("shows 80 characters on one line, without hidden or reordering characters", () => {
    const shown = shownOf(`ls\n\u202e${"word ".repeat(40)}`);
    assert.isAtMost(Array.from(shown).length, 81);
    assert.notMatch(shown, /[\n\u202e]/u);
    assert.isTrue(shown.endsWith("…"));
  });

  it("says nothing for a request without text", () => {
    assert.isUndefined(approvalAction(null));
    assert.isUndefined(approvalAction("  "));
  });
});

describe("approvalReason", () => {
  const command = `curl https://example.com/${"folder/".repeat(20)}secret-place --output plain-name`;

  it("does not repeat the command, whole or in part", () => {
    assert.equal(
      approvalReason(`Could not check ${command}: dangerous removal`, command),
      "Could not check the command: dangerous removal",
    );
    const part = approvalReason(
      "The following part requires approval: secret-place --output plain-name",
      command,
    );
    assert.equal(part, "The following part requires approval: part of the command");
  });

  it("keeps a reason that only shares a word, and hides its secrets", () => {
    assert.equal(
      approvalReason("The folder is outside the project", command),
      "The folder is outside the project",
    );
    assert.notInclude(approvalReason(`It sends TOKEN="a"${REST}`, command)!, REST);
    assert.isUndefined(approvalReason(null, command));
  });
});
