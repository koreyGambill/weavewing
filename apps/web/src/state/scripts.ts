import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  type EnvironmentId,
  SCRIPT_OUTPUT_SHOWN_CHARS,
  type ScriptOutputEvent,
  type ScriptsUpdateInput,
  WS_METHODS,
} from "@weave/contracts";
import * as Stream from "effect/Stream";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { useAtomCommand } from "./use-atom-command";

export const scriptsLive = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "scripts:live",
  tag: WS_METHODS.scriptsSubscribe,
});

/** The whole text shown, from the pieces the server sends. */
function joinScriptOutput(
  shown: ScriptOutputEvent | null,
  event: ScriptOutputEvent,
): ScriptOutputEvent {
  if (!event.append || shown === null) return event;
  const text = shown.text + event.text;
  return {
    ...event,
    text: text.slice(-SCRIPT_OUTPUT_SHOWN_CHARS),
    cut: shown.cut || text.length > SCRIPT_OUTPUT_SHOWN_CHARS,
  };
}

export const scriptOutputLive = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "scripts:output",
  tag: WS_METHODS.scriptsOutput,
  transform: (stream) =>
    stream.pipe(
      Stream.mapAccum(
        (): ScriptOutputEvent | null => null,
        (shown, event) => {
          const next = joinScriptOutput(shown, event);
          return [next, [next]] as const;
        },
      ),
    ),
});

export const updateScripts = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "scripts:update",
  tag: WS_METHODS.scriptsUpdate,
});
const runScript = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "scripts:run",
  tag: WS_METHODS.scriptsRun,
});
const stopScript = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "scripts:stop",
  tag: WS_METHODS.scriptsStop,
});

/** Each action says when it failed, and whether it worked. */
export function useScriptActions(environmentId: EnvironmentId) {
  const update = useAtomCommand(updateScripts, "scripts update");
  const run = useAtomCommand(runScript, "script run");
  const stop = useAtomCommand(stopScript, "script stop");
  const said = async (title: string, command: ReturnType<typeof update>) => {
    const result = await command;
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    return result._tag === "Success";
  };
  return {
    update: (input: ScriptsUpdateInput) =>
      said("Could not change the scripts", update({ environmentId, input })),
    run: (path: string) =>
      said("Could not run the script", run({ environmentId, input: { path } })),
    stop: (path: string) =>
      said("Could not stop the script", stop({ environmentId, input: { path } })),
  };
}
