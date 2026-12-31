import type { EnvironmentId } from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CircleAlertIcon } from "lucide-react";
import { ComposerControl } from "./ComposerControl";

/** Stands in for the model picker and opens the Welcome page's agents for this computer. */
export function AgentSetupControl(props: { environmentId: EnvironmentId; hint: string }) {
  const navigate = useNavigate();
  return (
    <ComposerControl
      type="button"
      onClick={() => void navigate({ to: "/welcome", hash: `agents:${props.environmentId}` })}
      data-chat-provider-unavailable="true"
      className="shrink-0"
    >
      <CircleAlertIcon className="size-4" />
      {props.hint.startsWith("Sign in") ? "Sign in" : "Set up an agent"}
    </ComposerControl>
  );
}
