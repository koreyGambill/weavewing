import { AuthStandardClientScopes } from "@weave/contracts";
import { resolveCommandPath } from "@weave/shared/shell";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Command, Flag, GlobalFlag } from "effect/cli";
import * as CliError from "effect/cli/CliError";
import { FetchHttpClient } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  readAppliedKeyGeneration,
  readRunningTailcatAddress,
  resolveTailcatBinary,
  TAILCAT_INSTALL_HINT,
} from "../tailcat/Tailcat.ts";
import { DEFAULT_TAILSCALE_SERVE_PORT } from "@weave/tailscale";
import { baseDirFlag, resolveCliAuthConfig } from "./config.ts";
import { resolveHostCliCommand } from "./invocation.ts";
import { discoverPairTarget, makePairServerConfig, printPairing } from "./pair.ts";

// A running server sees the saved setting through its settings-file watcher, then starts tailcat.
const START_TIMEOUT = Duration.seconds(60);
const STOP_TIMEOUT = Duration.seconds(15);

/** Saves tailcat on or off; with `rotate`, also asks for a new key. Returns the key generation. */
const saveTailcatSetting = Effect.fn("connect.saveTailcatSetting")(function* (
  config: ServerConfig.ServerConfig["Service"],
  input: { readonly enabled: boolean; readonly rotate: boolean },
) {
  return yield* Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const current = yield* settings.getSettings;
    const saved = yield* settings.updateSettings({
      tailcatEnabled: input.enabled,
      ...(input.rotate ? { tailcatKeyGeneration: current.tailcatKeyGeneration + 1 } : {}),
    });
    return saved.tailcatKeyGeneration;
  }).pipe(
    Effect.provide(
      ServerSettings.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerSecretStore.layer,
            SqlitePersistence.layerCliConfig,
            ManagedPolicy.layer,
          ),
        ),
        Layer.provide(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
      ),
    ),
  );
});

/** Waits for the running server to start or stop tailcat, as its address file shows. */
const awaitTailcatRunning = (stateDir: string, running: boolean) =>
  readRunningTailcatAddress(stateDir).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("500 millis"),
      until: (address) => Option.isSome(address) === running,
    }),
    Effect.timeoutOption(running ? START_TIMEOUT : STOP_TIMEOUT),
    Effect.map(Option.flatten),
  );

export class TailcatRotationUnconfirmedError extends Schema.TaggedError<TailcatRotationUnconfirmedError>()(
  "TailcatRotationUnconfirmedError",
  {},
) {
  override get message(): string {
    return "The server did not confirm a new tailcat address in time, so the old one may still work. Run `weavewing status`, then `weavewing connect --rotate` again.";
  }
}

/**
 * Waits for the running server to report the rotation: it records the new key generation only
 * after the old tailcat has exited, then announces an address that differs from the old one.
 */
const awaitRotation = Effect.fn("connect.awaitRotation")(function* (
  stateDir: string,
  generation: number,
  previous: Option.Option<string>,
) {
  const confirmed = Effect.gen(function* () {
    const applied = yield* readAppliedKeyGeneration(stateDir);
    const address = yield* readRunningTailcatAddress(stateDir);
    return applied === generation &&
      Option.isSome(address) &&
      !Option.contains(previous, address.value)
      ? address
      : Option.none<string>();
  });
  const address = yield* confirmed.pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: Option.isSome }),
    Effect.timeoutOption(START_TIMEOUT),
    Effect.map(Option.flatten),
  );
  if (Option.isNone(address)) return yield* new TailcatRotationUnconfirmedError();
});

const explainNotRunning = Effect.fn("connect.explainNotRunning")(function* () {
  const binary = yield* resolveTailcatBinary(undefined);
  const found = binary !== "tailcat" || (yield* resolveCommandPath(binary)) !== null;
  yield* Console.log(
    found
      ? "Tailcat is on, but the server has not reported its address yet. Run `weavewing connect` in a moment, or `weavewing status` to check."
      : `Tailcat is on, but this build has no tailcat and none is on PATH. ${TAILCAT_INSTALL_HINT}`,
  );
});

export const connectCommand = Command.make("connect", {
  baseDir: baseDirFlag,
  off: Flag.Boolean("off").pipe(
    Flag.withDescription("Turn tailcat off and keep it off."),
    Flag.withDefault(false),
  ),
  rotate: Flag.Boolean("rotate").pipe(
    Flag.withDescription(
      "Give this machine a new tailcat address, so the old one stops working. Devices that reach it only through tailcat must pair again.",
    ),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withShortDescription("Reach this machine from any network through tailcat."),
  Command.withDescription(
    "Turn on tailcat for this machine's Weavewing server and print a pairing link. Tailcat carries connections over Tailscale's relays, with no tailnet or account, so the desktop and iOS apps can reach this machine from any network. Anyone holding the link's tailcat address can reach the server's port; a pairing code is still required. The choice is saved, so the server starts tailcat again after a restart.",
  ),
  Command.withExamples([
    { command: "weavewing connect", description: "Turn tailcat on and print a pairing link." },
    { command: "weavewing connect --off", description: "Turn tailcat off." },
    {
      command: "weavewing connect --rotate",
      description: "Replace a leaked tailcat address with a new one.",
    },
    { command: "weavewing status", description: "See whether tailcat is on and running." },
  ]),
  Command.withHandler(
    Effect.fn("cli.connect")(function* (flags) {
      if (flags.off && flags.rotate) {
        return yield* new CliError.UserError({
          cause: "rotate",
          userMessage: "Choose --off or --rotate, not both.",
        });
      }
      const enabled = !flags.off;
      if (enabled) {
        const policy = yield* ManagedPolicy.ManagedPolicy.pipe(Effect.provide(ManagedPolicy.layer));
        if (!ManagedLimits.allowsTailcat(policy)) {
          return yield* ManagedLimits.refuseTailcat(policy);
        }
      }
      const logLevel = Option.getOrElse(yield* GlobalFlag.LogLevel, () => "Warn" as const);
      const target = yield* discoverPairTarget(Option.getOrUndefined(flags.baseDir)).pipe(
        Effect.asSome,
        Effect.catchTags({ NoRunningServerError: () => Effect.succeedNone }),
      );
      const config = Option.isSome(target)
        ? yield* makePairServerConfig({ target: target.value, logLevel })
        : yield* resolveCliAuthConfig(flags, Option.some(logLevel), { quietLogs: true });
      const previous = yield* readRunningTailcatAddress(config.stateDir);
      const generation = yield* saveTailcatSetting(config, { enabled, rotate: flags.rotate });

      if (Option.isNone(target)) {
        const serve = (yield* resolveHostCliCommand("serve", [])).command;
        return yield* Console.log(
          !enabled
            ? "Tailcat is off."
            : flags.rotate
              ? `Tailcat is on. Its next start makes a new address, and the old one stops working: run \`${serve}\`, or \`weavewing up\` for the background service. Devices that reached this machine only through tailcat must pair again.`
              : `Tailcat is on. It starts with this machine's server: run \`${serve}\`, or \`weavewing up\` for the background service.`,
        );
      }
      if (flags.rotate) {
        yield* awaitRotation(config.stateDir, generation, previous);
        yield* Console.log(
          "Made a new tailcat address. The old one no longer reaches this machine; devices that reached it only through tailcat must pair again.",
        );
      }
      const address = yield* awaitTailcatRunning(config.stateDir, enabled);
      if (!enabled) {
        return yield* Console.log(
          Option.isNone(address)
            ? "Tailcat is off."
            : "Tailcat is off, but the server is still stopping it. Run `weavewing status` to check.",
        );
      }
      if (Option.isNone(address)) return yield* explainNotRunning();
      return yield* printPairing({
        baseDir: flags.baseDir,
        target: target.value,
        scopes: AuthStandardClientScopes,
        ttl: Option.none(),
        label: Option.none(),
        tailcatAddress: address.value,
        tailscale: false,
        tailscaleServePort: DEFAULT_TAILSCALE_SERVE_PORT,
      });
    }, Effect.provide(FetchHttpClient.layer)),
  ),
);
