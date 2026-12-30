/**
 * Meeting services by host, with the paths that join a meeting. Invitations also link to help
 * pages, dial-in numbers and meeting options on the same hosts.
 */
const MEETING_SERVICES: ReadonlyArray<{ readonly host: string; readonly path: RegExp }> = [
  { host: "meet.google.com", path: /^\/(?:[a-z]{3,}-[a-z]{3,}-[a-z]{3,}|lookup\/.+)/ },
  { host: "zoom.us", path: /^\/(?:j|s|w|my|wc)\/./ },
  { host: "zoom.com", path: /^\/(?:j|s|w|my|wc)\/./ },
  { host: "zoomgov.com", path: /^\/(?:j|s|w|my|wc)\/./ },
  { host: "teams.microsoft.com", path: /^\/(?:l\/meetup-join|meet)\/./ },
  { host: "teams.live.com", path: /^\/meet\/./ },
  { host: "webex.com", path: /\/(?:j\.php|meet\/.|join\/.|wbxmjs\/)/ },
  { host: "whereby.com", path: /^\/./ },
  { host: "meet.jit.si", path: /^\/./ },
  { host: "chime.aws", path: /^\/\d/ },
  { host: "meet.goto.com", path: /^\/./ },
  { host: "gotomeet.me", path: /^\/./ },
  { host: "global.gotomeeting.com", path: /^\/join\/./ },
  { host: "facetime.apple.com", path: /^\/join/ },
];
const MAX_LENGTH = 2000;

function isMeetingUrl(url: URL): boolean {
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    MEETING_SERVICES.some(
      ({ host, path }) =>
        (url.hostname === host || url.hostname.endsWith(`.${host}`)) && path.test(url.pathname),
    )
  );
}

/** The first link to a known meeting service in the texts, in the order given. */
export function findMeetingUrl(texts: ReadonlyArray<string>): string | undefined {
  for (const text of texts) {
    // Some feeds write descriptions as HTML.
    for (const [found] of text.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
      const raw = found.replaceAll("&amp;", "&").replace(/[).,;:!\]}>*]+$/, "");
      if (raw.length > MAX_LENGTH || !URL.canParse(raw)) continue;
      const url = new URL(raw);
      if (isMeetingUrl(url)) return url.href;
    }
  }
  return undefined;
}
