import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { PINNED_BITWING } from "../wingTools/ManagedBitwing.ts";

// A stand-in Go toolchain: `mode` picks a failure, `calls` and `env` record what Weavewing ran,
// and `bitwing-runs` records every run of the Bitwing it builds.
const fakeGo = `#!/bin/sh
here="$(cd "$(dirname "$0")/.." && pwd)"
mode="$(cat "$here/mode" 2>/dev/null)"
echo "$*" >> "$here/calls"
case "$1" in
  env) printf '%s\\n%s\\n' "$here" "$(cat "$here/goversion")" ;;
  mod)
    [ "$mode" = offline ] && { echo "dial tcp: lookup proxy.golang.org: no such host" >&2; exit 1; }
    [ "$mode" = badsum ] && { printf '{"Sum":"h1:tampered="}'; exit 0; }
    printf '{"Sum":"${PINNED_BITWING.sum}"}' ;;
  install)
    env | grep -i '^GO\\|^CGO' | sort > "$here/env"
    [ "$mode" = fail ] && { echo "compile error" >&2; exit 1; }
    mkdir -p "$GOBIN"
    # The built Bitwing records every run, so tests can prove it never ran.
    printf '#!/bin/sh\\necho "HOME=$HOME BITWING_DB=$BITWING_DB BITWING_REMOTE=$BITWING_REMOTE $*" >> "%s/bitwing-runs"\\n' "$here" > "$GOBIN/bitwing"
    # "ticket list" opens the ledger, which creates it, unless the test asks it to fail.
    printf '[ "$1 $2" = "ticket list" ] && { [ -f "%s/fail-create" ] && exit 1; mkdir -p "$(dirname "$BITWING_DB")"; : > "$BITWING_DB"; }\\n' "$here" >> "$GOBIN/bitwing"
    printf '[ "$1" = version ] && printf %%s "{\\\\"installed\\\\":\\\\"${PINNED_BITWING.version}\\\\"}"\\n' >> "$GOBIN/bitwing"
    printf 'exit 0\\n' >> "$GOBIN/bitwing"
    chmod 755 "$GOBIN/bitwing" ;;
esac
`;

/**
 * Writes a fake Go toolchain under `root` and returns the directory to put on PATH, which holds a
 * shim that forwards to it the way a version manager's shim does.
 */
export const writeFakeGo = Effect.fn("writeFakeGo")(function* (root: string, version = "go1.27.4") {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const goRoot = path.join(root, "goroot");
  const shims = path.join(root, "shims");
  yield* fs.makeDirectory(path.join(goRoot, "bin"), { recursive: true });
  yield* fs.makeDirectory(shims, { recursive: true });
  yield* fs.writeFileString(path.join(goRoot, "goversion"), version);
  yield* fs.writeFileString(path.join(goRoot, "bin", "go"), fakeGo);
  yield* fs.writeFileString(path.join(shims, "go"), `#!/bin/sh\nexec "${goRoot}/bin/go" "$@"\n`);
  for (const file of [path.join(goRoot, "bin", "go"), path.join(shims, "go")]) {
    yield* fs.chmod(file, 0o755);
  }
  return {
    shims,
    mode: (mode: string) => fs.writeFileString(path.join(goRoot, "mode"), mode),
    env: fs.readFileString(path.join(goRoot, "env")),
    failCreate: fs.writeFileString(path.join(goRoot, "fail-create"), ""),
    bitwingRuns: fs
      .readFileString(path.join(goRoot, "bitwing-runs"))
      .pipe(Effect.orElseSucceed(() => "")),
  };
});
