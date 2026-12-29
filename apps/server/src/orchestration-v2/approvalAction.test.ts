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
  ])("ends %s where the secret begins, and says when it goes on", (command) => {
    const shown = approvalAction(command)!;
    assert.notInclude(shown.action, REST);
    assert.isTrue(shown.action.endsWith("••••"));
    const after = command.slice(command.lastIndexOf(REST) + REST.length);
    // What follows the secret's own word, as its last letters are still the secret.
    if (/[\s;&|@].*\w/s.test(after)) assert.isTrue(shown.more);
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
    ["SHOP_API_TOKEN=x run && rm -rf old", "SHOP_API_TOKEN=••••"],
    ['curl -H "Authorization: Bearer x" https://example.com', 'curl -H "Authorization: ••••'],
    ["curl -H Cookie:x example.com && rm -rf ~/work", "curl -H Cookie:••••"],
    ["COOKIE=x\nreboot", "COOKIE=••••"],
    ["TOKEN=x&reboot", "TOKEN=••••"],
    ["TOKEN=x;reboot", "TOKEN=••••"],
    ["TOKEN=x|reboot", "TOKEN=••••"],
    ["TOKEN=$(reboot)", "TOKEN=••••"],
    ["TOKEN=`reboot`", "TOKEN=••••"],
    ["TOKEN=x>file", "TOKEN=••••"],
    ["git clone https://sam:x@example.com/acme.git", "git clone https://••••"],
    ['TOKEN="x; rm -rf ~/work', "TOKEN=••••"],
    ["echo -----BEGIN PRIVATE KEY-----\nreboot", "echo -----BEGIN PRIVATE KEY-----••••"],
  ])("lets nothing after the secret of %s hide unsaid", (command, action) =>
    assert.deepEqual(approvalAction(command), { action, more: true }),
  );

  it("claims nothing more when the command ends with the secret", () =>
    assert.deepEqual(approvalAction("run --token=x"), { action: "run --token=••••", more: false }));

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
    assert.equal(approvalReason(`It sends TOKEN="a"${REST}`, command), "It sends TOKEN=••••");
    assert.equal(approvalReason("TOKEN=x is needed", command), "TOKEN=•••• and more");
    assert.equal(approvalReason("It uses tools", "ls"), "It uses tools");
    assert.isUndefined(approvalReason(null, command));
  });
});
