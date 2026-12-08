import type { ScheduledTaskWebhookEndpoint } from "@weave/contracts";
import { isLocalLoopbackHost } from "@weave/shared/hostClassification";

export interface WebhookAddress {
  readonly address: string;
  readonly copyable: boolean;
  readonly note: string | null;
}

export function webhookAddress(
  endpoint: ScheduledTaskWebhookEndpoint,
  httpBaseUrl: string | null,
): WebhookAddress {
  if (httpBaseUrl === null) {
    return {
      address: endpoint.path,
      copyable: false,
      note: "Callers need this environment's address, such as a Tailscale or public URL.",
    };
  }
  const url = new URL(endpoint.path, httpBaseUrl);
  return {
    address: url.href,
    copyable: true,
    note: isLocalLoopbackHost(url.hostname)
      ? "Only this computer can call this address."
      : "Works wherever this environment's address is reachable, for example over Tailscale or your own proxy.",
  };
}
