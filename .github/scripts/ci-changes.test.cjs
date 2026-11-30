const assert = require("node:assert/strict");
const test = require("node:test");

const { decide, readWorkspace } = require("./ci-changes.cjs");

const workspace = readWorkspace();
const outputs = (files) => decide(files, workspace).outputs;

test("a vendored web archive change runs release smoke", () => {
  const result = outputs(["apps/web/deps/heic-to-1.5.2-pinned-9f37f554.tgz"]);
  assert.equal(result.release_smoke, true);
  assert.equal(result.build, true);
});

test("a vendored mobile archive change runs release smoke", () => {
  assert.equal(
    outputs(["apps/mobile/deps/react-native-screens-5.0.0-t3.58.tgz"]).release_smoke,
    true,
  );
});

test("an ordinary web source change does not run release smoke", () => {
  assert.equal(outputs(["apps/web/src/lib/imageCompression.ts"]).release_smoke, false);
});
