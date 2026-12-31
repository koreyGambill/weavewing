import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ofBrowser, readStored, writeStored } from "../../profiles/profileStorage";

const STORAGE_KEY = "weave:confirmed-sign-ins:v1";
const Notes = Schema.fromJsonString(Schema.Array(Schema.String));
const decode = Schema.decodeUnknownOption(Notes);
const encode = Schema.encodeSync(Notes);

const read = (): ReadonlyArray<string> =>
  Option.getOrElse(decode(readStored(ofBrowser, STORAGE_KEY)), () => []);

const write = (ids: ReadonlyArray<string>) =>
  writeStored(ofBrowser, STORAGE_KEY, ids.length === 0 ? null : encode(ids));

/**
 * The machines of this desktop app whose server confirmed the last sign-in. Only for these may a
 * start show the saved list before the server has answered. A browser never keeps such a note.
 */
export const hasConfirmedSignIn = (environmentId: EnvironmentId): boolean =>
  window.desktopBridge !== undefined && read().includes(environmentId);

export const hasAnyConfirmedSignIn = (): boolean =>
  window.desktopBridge !== undefined && read().length > 0;

export function rememberConfirmedSignIn(environmentId: EnvironmentId): void {
  if (window.desktopBridge === undefined || hasConfirmedSignIn(environmentId)) return;
  write([...read(), environmentId]);
}

/** True once this device has kept a note that it was told to delete. */
export const stuckNoteAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-stuck-sign-in-note"),
);

export function forgetConfirmedSignIn(environmentId: EnvironmentId): void {
  const ids = read();
  if (!ids.includes(environmentId)) return;
  write(ids.filter((id) => id !== environmentId));
  // A full storage takes no shorter list, but lets all of it go. The others are noted again.
  if (read().includes(environmentId)) write([]);
  if (read().includes(environmentId)) appAtomRegistry.set(stuckNoteAtom, true);
}
