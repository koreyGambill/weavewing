import {
  BrowserProfileId,
  INCOGNITO_BROWSER_PROFILE_ID,
  PreviewAppearancePreference,
  type PreviewSessionSnapshot,
  PreviewViewportSetting,
  PreviewZoomFactor,
} from "@weave/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * What a browser tab keeps on this device to open its page again after the server restarted. The
 * server holds pages in memory only. An address may be private: never log it or put it in an error.
 */
const ReturningPageSchema = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  /** The run of the server that had the page. In another run a missing page was not closed. */
  serverEpoch: Schema.NonEmptyString,
  viewport: Schema.optional(PreviewViewportSetting),
  profileId: Schema.optional(BrowserProfileId),
  zoomFactor: Schema.optional(PreviewZoomFactor),
  colorScheme: Schema.optional(PreviewAppearancePreference),
});
export type ReturningPage = typeof ReturningPageSchema.Type;

const decodePage = Schema.decodeUnknownOption(ReturningPageSchema);

function webAddress(address: string): URL | null {
  const url = URL.parse(address);
  return url?.protocol === "https:" || url?.protocol === "http:" ? url : null;
}

const SIGN_IN_VALUE = /^(?:access_token|id_token|refresh_token|SAMLResponse|SAMLRequest)$/i;

/** The names of a sign-in's own values, which work once. `code` alone is an ordinary word. */
function signInNames(values: URLSearchParams): string[] {
  const names = [...values.keys()].filter((name) => SIGN_IN_VALUE.test(name));
  return values.has("code") && values.has("state") ? [...names, "code", "state"] : names;
}

/** The address without a sign-in's values, and whether it had any. */
function withoutSignIn(url: URL): { readonly address: string; readonly hadSignIn: boolean } {
  const query = signInNames(url.searchParams);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const inFragment = signInNames(fragment).length > 0;
  if (query.length === 0 && !inFragment) return { address: url.href, hadSignIn: false };
  const clean = new URL(url);
  for (const name of query) clean.searchParams.delete(name);
  // Such a fragment is the sign-in's answer as a whole, not a place in the page.
  if (inFragment) clean.hash = "";
  return { address: clean.href, hadSignIn: true };
}

/** What to keep for a tab, given what it kept before. Null when it cannot come back. */
export function pageToReturn(
  snapshot: PreviewSessionSnapshot,
  serverEpoch: string,
  before: ReturningPage | null,
): ReturningPage | null {
  const { tabId, navStatus, viewport, profileId, zoomFactor, colorScheme } = snapshot;
  // An older server names its tabs anew in each run, so a saved one could be taken for another.
  if (!tabId.endsWith(serverEpoch)) return null;
  if (profileId === INCOGNITO_BROWSER_PROFILE_ID) return null;
  const settings = {
    serverEpoch,
    ...(viewport === undefined ? {} : { viewport }),
    ...(profileId === undefined ? {} : { profileId }),
    ...(zoomFactor === undefined ? {} : { zoomFactor }),
    ...(colorScheme === undefined ? {} : { colorScheme }),
  };
  const kept = before && { url: before.url, title: before.title, ...settings };
  if (navStatus._tag === "Idle") return kept;
  const url = webAddress(navStatus.url);
  if (url === null) return null;
  // A redirect passes through addresses the user never saw.
  if (navStatus._tag === "Loading" && kept) return kept;
  const { address, hadSignIn } = withoutSignIn(url);
  return hadSignIn && kept ? kept : { url: address, title: navStatus.title, ...settings };
}

/** Reads what an earlier session of the app saved. Null for anything it cannot use. */
export function readReturningPage(saved: unknown): ReturningPage | null {
  const page = Option.getOrNull(decodePage(saved));
  if (page === null || page.profileId === INCOGNITO_BROWSER_PROFILE_ID) return null;
  return webAddress(page.url) === null ? null : page;
}
