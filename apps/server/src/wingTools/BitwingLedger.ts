// @effect-diagnostics nodeBuiltinImport:off - a short key hash needs no Digest service here.
import * as HostProcess from "@weave/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import { PINNED_BITWING } from "./ManagedBitwing.ts";

const Approval = Schema.Struct({
  key: Schema.String,
  location: Schema.String,
  version: Schema.String,
});
const decodeApproval = Schema.decodeUnknownOption(Schema.fromJsonString(Approval));
const encodeApproval = Schema.encodeSync(Schema.fromJsonString(Approval));

/**
 * Which ledger Weavewing's own Bitwing would open, and whether a person allowed that. `blocked`
 * means the ledger cannot be identified, so the copy must not run.
 */
export type LedgerGate =
  | { readonly kind: "blocked" }
  | {
      readonly kind: "ready";
      /** The ledger's real path, links resolved; it stays on the server and pins every run. */
      readonly path: string;
      readonly location: string;
      readonly exists: boolean;
      readonly key: string;
      readonly approved: boolean;
    };

/**
 * Tracks whether Weavewing's own Bitwing may open the machine's ledger, and how to run it so it
 * opens only that. Inspecting never runs Bitwing or opens the ledger. The approval lives in
 * Weavewing's state directory, apart from the copy it installed and from the user's Bitwing data.
 */
export const makeBitwingLedger = Effect.fn("BitwingLedger.make")(function* (options: {
  readonly approvalPath: string;
  /** A home of Weavewing's own for its copy, so Bitwing's start-up housekeeping stays there. */
  readonly home: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // Resolves links in the directories above the ledger, including ones not created yet.
  const canonical = Effect.fn("BitwingLedger.canonical")(function* (file: string) {
    let directory = path.dirname(file);
    const rest = [path.basename(file)];
    while (!(yield* fs.exists(directory).pipe(Effect.orElseSucceed(() => false)))) {
      const parent = path.dirname(directory);
      if (parent === directory) break;
      rest.unshift(path.basename(directory));
      directory = parent;
    }
    const real = yield* fs.realPath(directory).pipe(Effect.orElseSucceed(() => directory));
    return path.join(real, ...rest);
  });

  const inspect = Effect.fn("BitwingLedger.inspect")(function* (): Effect.fn.Return<LedgerGate> {
    // The same choice Bitwing makes: BITWING_DB exactly as set, else ~/.bitwing/bitwing.db.
    const configured = (yield* HostProcess.Environment).BITWING_DB;
    const home = yield* HostProcess.HomeDirectory;
    const named = configured
      ? path.resolve(configured)
      : home
        ? path.join(home, ".bitwing", "bitwing.db")
        : null;
    if (named === null) return { kind: "blocked" };
    const ledger = yield* canonical(named);
    const found = yield* fs.lstat(ledger).pipe(
      Effect.map((info) => Option.some(info.type)),
      Effect.catchTags({
        PlatformError: (error) =>
          Effect.succeed(error.reason._tag === "NotFound" ? Option.none() : Option.some("Unknown")),
      }),
    );
    // A link, directory or unreadable entry could be anything, so Weavewing will not open it.
    if (Option.isSome(found) && found.value !== "File") return { kind: "blocked" };
    const realHome = home ? yield* fs.realPath(home).pipe(Effect.orElseSucceed(() => home)) : "";
    // Anyone who may read status sees this, so a path outside home shows only its file name.
    const location =
      realHome && ledger.startsWith(`${realHome}${path.sep}`)
        ? `~${ledger.slice(realHome.length)}`
        : `${configured ? "BITWING_DB" : "the ledger"} (${path.basename(ledger)})`;
    // Whether a ledger is there is part of what a person is shown, so it is part of the key: a
    // ledger that appears or vanishes after the prompt opened invalidates the answer.
    const exists = Option.isSome(found);
    const key = NodeCrypto.createHash("sha256")
      .update(`${ledger}\n${PINNED_BITWING.version}\n${exists ? "existing" : "missing"}`)
      .digest("hex")
      .slice(0, 32);
    const record = yield* fs
      .readFileString(options.approvalPath)
      .pipe(Effect.map(decodeApproval), Effect.orElseSucceed(Option.none));
    return {
      kind: "ready",
      path: ledger,
      location,
      exists,
      key,
      approved: Option.isSome(record) && record.value.key === key,
    };
  });

  /** Prepares Weavewing's own home, which every run of its copy uses. */
  const prepareHome = fs.makeDirectory(options.home, { recursive: true });

  /** Records that a person allowed this ledger and build; the record names both. */
  const approve = Effect.fn("BitwingLedger.approve")(function* (gate: {
    readonly key: string;
    readonly location: string;
  }) {
    yield* fs.makeDirectory(path.dirname(options.approvalPath), { recursive: true });
    yield* prepareHome;
    const temporary = `${options.approvalPath}.${NodeCrypto.randomUUID()}.tmp`;
    yield* fs.writeFileString(
      temporary,
      encodeApproval({ key: gate.key, location: gate.location, version: PINNED_BITWING.version }),
    );
    yield* fs.rename(temporary, options.approvalPath);
  });

  /** Forgets the approval, so a copy installed later asks again. */
  const revoke = fs.remove(options.approvalPath).pipe(Effect.orElseSucceed(() => undefined));

  /**
   * The environment a run of Weavewing's copy needs: exactly the approved ledger, never a remote
   * profile, and a home of Weavewing's own on every platform, so the user's other Bitwing files,
   * settings and server state are never read or rewritten.
   */
  const environment = (gate: { readonly path: string }) => ({
    HOME: options.home,
    USERPROFILE: options.home,
    XDG_CONFIG_HOME: path.join(options.home, ".config"),
    XDG_CACHE_HOME: path.join(options.home, ".cache"),
    XDG_DATA_HOME: path.join(options.home, ".local", "share"),
    XDG_STATE_HOME: path.join(options.home, ".local", "state"),
    APPDATA: path.join(options.home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(options.home, "AppData", "Local"),
    BITWING_DB: gate.path,
    BITWING_REMOTE: "off",
  });

  return { inspect, approve, revoke, environment, prepareHome };
});
