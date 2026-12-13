import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ProcessRunner from "../processRunner.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as WingTools from "./WingTools.ts";

const fixtureCli = (version: object) => `#!/bin/sh
[ "$1" = version ] && printf '%s' '${JSON.stringify(version)}'
`;

// A synthetic bitwing on an isolated PATH, so no real installation is read.
const harness = Effect.fn("harness")(function* (input: {
  readonly cli?: object;
  readonly enabled?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const bin = yield* fs.makeTempDirectoryScoped({ prefix: "weave-wing-tools-" });
  const executable = path.join(bin, "bitwing");
  if (input.cli) {
    yield* fs.writeFileString(executable, fixtureCli(input.cli));
    yield* fs.chmod(executable, 0o755);
  }
  const context = yield* Layer.build(
    WingTools.layer.pipe(
      Layer.provide(ProcessRunner.layer),
      Layer.provide(
        ServerSettingsService.layerTest(
          input.enabled === undefined ? {} : { wingTools: { bitwing: { enabled: input.enabled } } },
        ),
      ),
    ),
  );
  const service = Context.get(context, WingTools.WingTools);
  const withPath = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provideService(HostProcess.Environment, { PATH: bin }));
  return {
    executable,
    bitwingExecutable: withPath(service.bitwingExecutable),
    status: withPath(Stream.runHead(service.status).pipe(Effect.map(Option.getOrThrow))),
  };
});

it.layer(NodeServices.layer)("WingTools", (it) => {
  it.effect("reports an existing Bitwing as on by default and resolves its absolute path", () =>
    Effect.gen(function* () {
      const h = yield* harness({ cli: { installed: "v1.4.0", binary: "/elsewhere/bitwing" } });
      expect(yield* h.status).toEqual({ bitwing: { state: "on", version: "v1.4.0" } });
      expect(yield* h.bitwingExecutable).toBe(h.executable);
    }).pipe(Effect.scoped),
  );

  it.effect("identifies a source build by its revision", () =>
    Effect.gen(function* () {
      const h = yield* harness({
        cli: { installed: "(devel)", vcs_revision: "88bdcdd196d96815a2d86abe515d519b923ce823" },
      });
      expect(yield* h.status).toEqual({ bitwing: { state: "on", version: "88bdcdd196d9" } });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a detected Bitwing visible but unused while it is turned off", () =>
    Effect.gen(function* () {
      const h = yield* harness({ cli: { installed: "v1.4.0" }, enabled: false });
      expect(yield* h.status).toEqual({ bitwing: { state: "off", version: "v1.4.0" } });
      expect(yield* h.bitwingExecutable).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("reports Bitwing missing when it is not on the server's PATH", () =>
    Effect.gen(function* () {
      const h = yield* harness({});
      expect(yield* h.status).toEqual({ bitwing: { state: "missing" } });
      expect(yield* h.bitwingExecutable).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("omits the version when the CLI does not answer with valid output", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const h = yield* harness({ cli: {} });
      yield* fs.writeFileString(h.executable, "#!/bin/sh\necho not json\n");
      expect(yield* h.status).toEqual({ bitwing: { state: "on" } });
    }).pipe(Effect.scoped),
  );
});
