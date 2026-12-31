// @effect-diagnostics-next-line nodeBuiltinImport:off -- A synchronous digest inside a pure function.
import * as NodeCrypto from "node:crypto";

import type { ProfileId } from "@weave/contracts";

/**
 * A profile's id as part of a file's name. It never changes with the profile's name, and an id that
 * is no plain name becomes a hash, so the file stays in its folder.
 */
export const profileFileName = (id: ProfileId) =>
  /^[a-z0-9-]{1,40}$/.test(id)
    ? id
    : `profile-${NodeCrypto.createHash("sha256").update(id).digest("hex").slice(0, 12)}`;
