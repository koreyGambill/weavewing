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
      readonly location: string;
      readonly exists: boolean;
      readonly key: string;
      readonly approved: boolean;
    };

/**
 * Tracks whether Weavewing's own Bitwing may open the machine's ledger. It only inspects the file
 * and the approval record; it never runs Bitwing or opens the ledger. The approval lives in
 * Weavewing's state directory, apart from the copy it installed and from the user's Bitwing data.
 */
export const makeBitwingLedger = Effect.fn("BitwingLedger.make")(function* (options: {
  readonly approvalPath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // The same choice Bitwing makes: BITWING_DB when set, else ~/.bitwing/bitwing.db.
  const destination = Effect.gen(function* () {
    const configured = (yield* HostProcess.Environment).BITWING_DB?.trim();
    if (configured) return path.resolve(configured);
    const home = yield* HostProcess.HomeDirectory;
    return home ? path.join(home, ".bitwing", "bitwing.db") : null;
  });

  const inspect = Effect.fn("BitwingLedger.inspect")(function* (): Effect.fn.Return<LedgerGate> {
    const ledger = yield* destination;
    if (ledger === null) return { kind: "blocked" };
    const found = yield* fs.lstat(ledger).pipe(
      Effect.map((info) => Option.some(info.type)),
      Effect.catchTags({
        PlatformError: (error) =>
          Effect.succeed(error.reason._tag === "NotFound" ? Option.none() : Option.some("Unknown")),
      }),
    );
    // A link, directory or unreadable entry could be anything, so Weavewing will not open it.
    if (Option.isSome(found) && found.value !== "File") return { kind: "blocked" };
    const home = yield* HostProcess.HomeDirectory;
    const location =
      home && ledger.startsWith(`${home}${path.sep}`) ? `~${ledger.slice(home.length)}` : ledger;
    const key = NodeCrypto.createHash("sha256")
      .update(`${ledger}\n${PINNED_BITWING.version}`)
      .digest("hex")
      .slice(0, 32);
    const record = yield* fs
      .readFileString(options.approvalPath)
      .pipe(Effect.map(decodeApproval), Effect.orElseSucceed(Option.none));
    return {
      kind: "ready",
      location,
      exists: Option.isSome(found),
      key,
      approved: Option.isSome(record) && record.value.key === key,
    };
  });

  /** Records that a person allowed this ledger and build; the record names both. */
  const approve = Effect.fn("BitwingLedger.approve")(function* (gate: {
    readonly key: string;
    readonly location: string;
  }) {
    yield* fs.makeDirectory(path.dirname(options.approvalPath), { recursive: true });
    const temporary = `${options.approvalPath}.${NodeCrypto.randomUUID()}.tmp`;
    yield* fs.writeFileString(
      temporary,
      encodeApproval({ key: gate.key, location: gate.location, version: PINNED_BITWING.version }),
    );
    yield* fs.rename(temporary, options.approvalPath);
  });

  return { inspect, approve };
});
