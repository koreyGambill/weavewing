import { doctorCommand } from "./cli/doctor.ts";
import { policyCommand } from "./cli/policy.ts";
import { CLI_COMMAND_NAME } from "@weave/shared/releaseIdentity";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Command } from "effect/cli";
import * as CliError from "effect/cli/CliError";

import * as NetService from "@weave/shared/Net";
import packageJson from "../package.json" with { type: "json" };
import { acpMcpBridgeCommand, acpMcpCallCommand } from "./cli/acpMcpBridge.ts";
import { authCommand } from "./cli/auth.ts";
import { environmentCommand } from "./cli/environment.ts";
import { appCommand } from "./cli/app.ts";
import { browserCommand } from "./cli/browser.ts";
import { connectCommand } from "./cli/connect.ts";
import { pairCommand } from "./cli/pair.ts";
import { extendConnectionAttemptTimeout, keepOutboundFetchOnHttp1 } from "./outboundHttp.ts";
import { sharedServerCommandFlags } from "./cli/config.ts";
import { projectCommand } from "./cli/project.ts";
import { threadCommand } from "./cli/thread.ts";
import { channelCommand } from "./cli/channel.ts";
import {
  isServerDirectoryArgument,
  runDefaultServerCommand,
  serveCommand,
  startCommand,
} from "./cli/server.ts";
import { updateCommand } from "./cli/update.ts";
import {
  confirmCliInstall,
  inTerminalForeground,
  installCommand,
  offerCliInstall,
} from "./cli/install.ts";
import { uninstallCommand } from "./cli/uninstall.ts";
import { migrateHomeCommand } from "./cli/migrateHome.ts";
import { runServiceLauncherCli } from "./cli/serviceLauncher.ts";
import { speechWorkerCommand } from "./cli/speechWorker.ts";
import { claudeHistoryCommand } from "./cli/claudeHistory.ts";
import { sshHelperCommand } from "./cli/sshHelper.ts";
import { serviceCommand } from "./cli/service.ts";
import { servicePreflightCommand } from "./cli/servicePreflight.ts";
import { themeCommand } from "./cli/theme.ts";
import { traceCommand } from "./cli/trace.ts";
import { triageCommand } from "./cli/triage.ts";
import { statusCommand, upCommand } from "./cli/up.ts";

const layerCliRuntime = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer);

export const makeCli = () =>
  Command.make(CLI_COMMAND_NAME, { ...sharedServerCommandFlags }).pipe(
    Command.withDescription(
      "Run Weavewing in this terminal and open it in your browser. To use it from your other devices, run `weavewing up`.",
    ),
    Command.withHandler(runDefaultServerCommand),
    Command.withSubcommands([
      Command.make("help").pipe(
        Command.withDescription("Show command help."),
        Command.withHandler(() =>
          Effect.fail(new CliError.ShowHelp({ commandPath: [CLI_COMMAND_NAME], errors: [] })),
        ),
      ),
      acpMcpBridgeCommand,
      acpMcpCallCommand,
      startCommand,
      serveCommand,
      appCommand,
      pairCommand,
      connectCommand,
      authCommand,
      environmentCommand,
      browserCommand,
      projectCommand,
      threadCommand,
      channelCommand,
      upCommand,
      statusCommand,
      serviceCommand,
      updateCommand,
      installCommand,
      uninstallCommand,
      migrateHomeCommand,
      // bin.ts runs the bare service invocation; this keeps flags and help working like other commands.
      Command.make("__service-launcher").pipe(
        Command.unlisted,
        // The launcher owns shutdown until its child exits; `runMain` would interrupt that shutdown.
        Command.withHandler(() => Effect.sync(() => void runServiceLauncherCli())),
      ),
      claudeHistoryCommand,
      speechWorkerCommand,
      sshHelperCommand,

      servicePreflightCommand,
      themeCommand,
      traceCommand,
      doctorCommand,
      policyCommand,
      triageCommand,
    ]),
  );

export const cli = makeCli();

const HELP_FLAGS = new Set(["--help", "-h"]);

/**
 * The CLI framework answers `--help` before it reports an unknown subcommand, so `weavewing typo
 * --help` would print help and exit 0. Dropping the help flag after an unknown word lets that word
 * fail the command, so a script calling a command this version lacks sees an error.
 */
const resolveCliArgs = Effect.fn("cli.resolveCliArgs")(function* (args: ReadonlyArray<string>) {
  const end = args.indexOf("--");
  const head = end === -1 ? args : args.slice(0, end);
  if (!head.some((arg) => HELP_FLAGS.has(arg))) return args;
  let command: Command.Command.Any = cli;
  for (const word of head) {
    if (word.startsWith("-")) break;
    const subcommands = command.subcommands.flatMap((group) => group.commands);
    const next = subcommands.find((sub) => sub.name === word || sub.alias === word);
    if (next !== undefined) {
      command = next;
      continue;
    }
    if (subcommands.length === 0) break;
    if (command === cli && (yield* isServerDirectoryArgument(word))) break;
    return args.filter((arg, index) => (end !== -1 && index >= end) || !HELP_FLAGS.has(arg));
  }
  return args;
});

/** Runs the CLI for these arguments, as the `weavewing` command does for its own. */
export const runCliArgs = (args: ReadonlyArray<string>) =>
  resolveCliArgs(args).pipe(Effect.flatMap(Command.runWith(cli, { version: packageJson.version })));

export function runCli() {
  extendConnectionAttemptTimeout();
  keepOutboundFetchOnHttp1();
  offerCliInstall({
    args: process.argv.slice(2),
    // A child started over IPC (a service launcher) has no one to answer.
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY) && process.send === undefined,
    foreground: inTerminalForeground,
    confirm: confirmCliInstall,
  }).pipe(
    // The offer handles its own errors; even an unexpected defect must not stop the command.
    Effect.catchDefect(() => Effect.succeed(true)),
    Effect.flatMap((proceed) =>
      proceed
        ? runCliArgs(process.argv.slice(2))
        : Effect.sync(() => {
            process.exitCode = 130;
          }),
    ),
    Effect.scoped,
    Effect.provide(layerCliRuntime),
    NodeRuntime.runMain,
  );
}
