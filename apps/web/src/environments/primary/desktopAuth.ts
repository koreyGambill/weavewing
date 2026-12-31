import * as Schema from "effect/Schema";

class DesktopCredentialRejectedError extends Schema.TaggedError<DesktopCredentialRejectedError>()(
  "DesktopCredentialRejectedError",
  {},
) {
  override get message(): string {
    return "The server rejected the desktop app's sign-in.";
  }
}

export const isDesktopCredentialRejected = Schema.is(DesktopCredentialRejectedError);

let desktopBearerTokenPromise: Promise<string> | null = null;

export function readDesktopPrimaryBearerToken(): Promise<string | null> {
  if (typeof window === "undefined") {
    return Promise.resolve(null);
  }
  const bridge = window.desktopBridge;
  if (!bridge) {
    return Promise.resolve(null);
  }

  desktopBearerTokenPromise ??= bridge
    .getLocalEnvironmentBearerToken()
    .then((token) => {
      if (token === null) throw new DesktopCredentialRejectedError();
      return token;
    })
    .catch((error) => {
      desktopBearerTokenPromise = null;
      throw error;
    });
  return desktopBearerTokenPromise;
}

export function __resetDesktopPrimaryAuthForTests(): void {
  desktopBearerTokenPromise = null;
}
