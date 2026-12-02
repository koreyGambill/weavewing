const PEER_TEXT_MAX = 200;

/** Text a linked machine chose, made safe to show: no control characters, and bounded. */
export const peerText = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "").slice(0, PEER_TEXT_MAX);
