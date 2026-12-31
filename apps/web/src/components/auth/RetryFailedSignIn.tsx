import { useEffect, useEffectEvent } from "react";

/** The pause between two tries, so a server that is starting is not flooded. */
export const RETRY_SIGN_IN_AFTER_MS = 5_000;

/**
 * Asks again while the page shows that the sign-in failed, and at once when the desktop app reports
 * that its server is ready.
 */
export function RetryFailedSignIn({ onRetry }: { onRetry: () => Promise<void> }) {
  const retry = useEffectEvent(onRetry);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- polls the server, which cannot say by itself that it is back
  useEffect(() => {
    let isTrying = false;
    let isOver = false;
    let timer: ReturnType<typeof setTimeout>;
    const tryAgain = () => {
      if (isTrying) return;
      isTrying = true;
      clearTimeout(timer);
      void retry().finally(() => {
        isTrying = false;
        if (!isOver) timer = setTimeout(tryAgain, RETRY_SIGN_IN_AFTER_MS);
      });
    };
    timer = setTimeout(tryAgain, RETRY_SIGN_IN_AFTER_MS);
    const stopListening = window.desktopBridge?.onLocalEnvironmentReady?.(tryAgain);
    return () => {
      isOver = true;
      clearTimeout(timer);
      stopListening?.();
    };
  }, []);
  return null;
}
