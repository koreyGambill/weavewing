import { assert, describe, it } from "@effect/vitest";

import { approvalAction, approvalReason } from "./approvalAction.ts";

const SECRET = "hunter2Zq9";

describe("approvalAction", () => {
  it.each([
    [`API_TOKEN=${SECRET} ./deploy.sh`],
    [`export DB_PASSWORD="${SECRET} with spaces"; run`],
    [`curl -d '{"password": "${SECRET}"}' https://example.com`],
    [`tool --api-key ${SECRET} --verbose`],
    [`tool --token=${SECRET}`],
    [`tool --to\u200bken=${SECRET}`],
    [`curl -H "Authorization: Bearer ${SECRET}" https://example.com`],
    [`curl -H 'Cookie: sid=${SECRET}' https://example.com`],
    [`git clone https://sam:${SECRET}@example.com/acme.git`],
    [`git clone https://${SECRET}@example.com/acme.git`],
    [`curl -u sam:${SECRET} https://example.com`],
    [`sshpass -p ${SECRET} ssh host`],
    [`mysql -u sam -p${SECRET} shop`],
    [`login ghp_${SECRET}abcdef`],
    [`login sk-${SECRET}abcdef`],
    [`verify eyJ${SECRET}abc.${SECRET}.${SECRET}`],
    [`use ${SECRET}aaaaBBBBccccDDDDeeee11112222`],
    [`echo "-----BEGIN PRIVATE KEY-----\n${SECRET}\n" > key`],
  ])("hides the value in %s", (command) => {
    const shown = approvalAction(command);
    assert.notInclude(shown, SECRET);
    assert.include(shown, "••••");
  });

  it.each([
    ["rm -rf build"],
    ["git -C /work/acme/shop log --oneline -5 -- packages/tokens/src"],
    ["pnpm --filter @acme/session-list test"],
    ["mkdir -p build && ls"],
  ])("leaves %s as it is", (command) => assert.equal(approvalAction(command), command));

  it("hides a secret that the cut would have split", () => {
    const shown = approvalAction(`${"a ".repeat(36)}KEY_TOKEN=${SECRET}`)!;
    assert.notInclude(shown, SECRET.slice(0, 3));
  });

  it("shows 80 characters on one line, without hidden or reordering characters", () => {
    const shown = approvalAction(`ls\n\u202e${"word ".repeat(40)}`)!;
    assert.isAtMost(Array.from(shown).length, 81);
    assert.notMatch(shown, /[\n\u202e]/u);
    assert.isTrue(shown.endsWith("…"));
  });

  it("says nothing for a request without text", () => {
    assert.isUndefined(approvalAction(null));
    assert.isUndefined(approvalAction("  "));
  });
});

it("does not repeat the full command in the reason", () => {
  const command = `rm -rf ${"folder/".repeat(20)}`;
  assert.equal(
    approvalReason(`Could not check ${command}: dangerous removal`, command),
    "Could not check the command: dangerous removal",
  );
  assert.isUndefined(approvalReason(null, command));
});
