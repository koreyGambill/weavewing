// @effect-diagnostics nodeBuiltinImport:off -- streaming sha256s of the download and record names.
import * as NodeCrypto from "node:crypto";

import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestrationV2LinkOrigin,
  ProjectId,
  type ThreadHandoffBlob,
  type ThreadHandoffSibling,
  XwingEnvironmentCapture,
  type XwingEnvironmentCapturedRepository,
  type XwingEnvironmentPullRepository,
  type XwingEnvironmentPullResult,
  XwingEnvironmentId,
  XwingEnvironmentTransferReceipt,
  repositoryGroupingKeyOf,
  repositoryGroupingRemoteOf,
  type XwingEnvironmentSummary,
} from "@weave/contracts";
import { sanitizeBranchFragment, WORKTREE_BRANCH_PREFIX } from "@weave/shared/git";
import * as KeyedLock from "@weave/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { makeGitCheckoutLookup } from "../developmentEnvironments/DevelopmentEnvironmentCheckouts.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as EvidenceTransfer from "./EvidenceTransfer.ts";
import * as HandoffBlobs from "./HandoffBlobs.ts";
import { requireForkAwarePeer, updateFirst } from "./linkedProjects.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import { peerText } from "./peerText.ts";
import * as WorkspaceTransfer from "./WorkspaceTransfer.ts";

/** The linked-only tool a pulling machine calls on the machine it pulls from. */
export const CAPTURE_TOOL = "weave_xwing_environment_capture";

/** The most repository identities one capture is asked for. */
export const MAX_PULL_REPOSITORIES = 500;

const DOWNLOAD_TIMEOUT = "10 minutes";
const SHA256 = /^[0-9a-f]{64}$/;

/** Where one repository of a pull lands, decided once so every retry rebuilds the same thing. */
const PlannedRepository = Schema.Struct({
  tip: Schema.String,
  /** The linked machine's branch and whether edits came; absent in plans saved before them. */
  sourceBranch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  snapshot: Schema.optionalKey(Schema.Boolean),
  projectId: ProjectId,
  branch: Schema.String,
  commit: Schema.String,
  restoreSnapshot: Schema.NullOr(Schema.String),
  renamedFrom: Schema.NullOr(Schema.String),
  /** Its checkout held the pulled work; a retry checks it still does and never changes it. */
  landed: Schema.Boolean,
});
type PlannedRepository = typeof PlannedRepository.Type;

/**
 * One source environment's pulls from one linked machine. Retries of an incomplete pull keep its
 * generation and finish in the Xwing environment it recorded, found by id since its name can
 * change; a pull after a complete one starts the next. Plans are keyed by repository identity.
 */
const PullRecord = Schema.Struct({
  version: Schema.Literal(2),
  generation: Schema.Number,
  complete: Schema.Boolean,
  environmentId: Schema.NullOr(XwingEnvironmentId),
  repositories: Schema.Record(Schema.String, PlannedRepository),
  evidence: Schema.optionalKey(XwingEnvironmentTransferReceipt),
  scratch: Schema.optionalKey(XwingEnvironmentTransferReceipt),
});
const PullRecordJson = Schema.fromJsonString(PullRecord);
const decodePullRecord = Schema.decodeUnknownOption(PullRecordJson);
const encodePullRecord = Schema.encodeSync(PullRecordJson);

const sha256Of = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "This machine's links could not be read. Try again.",
  });

/** A failure's own message when it is one meant for people, which Xwing and Git errors are not. */
const messageOf = (error: unknown, fallback: string) =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  [
    "OrchestratorMcpFailure",
    "WorkspaceCaptureError",
    "WorkspaceImportError",
    "HandoffBlobError",
    "DevelopmentEnvironmentLifecycleError",
  ].includes(String(error._tag)) &&
  "message" in error
    ? String(error.message)
    : fallback;

type EnvironmentMatch =
  | { readonly kind: "active"; readonly environment: XwingEnvironmentSummary }
  | { readonly kind: "archived"; readonly environment: XwingEnvironmentSummary }
  | { readonly kind: "ambiguous" }
  | { readonly kind: "ambiguous-archived" }
  | { readonly kind: "missing" };

/** The environment a person named by its number, id or exact name, preferring active over archived. */
function findEnvironment(
  environments: ReadonlyArray<XwingEnvironmentSummary>,
  selector: string,
): EnvironmentMatch {
  const matchIn = (
    list: ReadonlyArray<XwingEnvironmentSummary>,
  ): XwingEnvironmentSummary | "ambiguous" | undefined => {
    const exact = list.find(
      (environment) =>
        environment.id === selector ||
        (environment.number !== undefined && String(environment.number) === selector),
    );
    if (exact !== undefined) return exact;
    const named = list.filter((environment) => environment.name === selector);
    return named.length > 1 ? "ambiguous" : named[0];
  };
  const active = matchIn(environments.filter((environment) => environment.status === "active"));
  if (active === "ambiguous") return { kind: "ambiguous" };
  if (active !== undefined) return { kind: "active", environment: active };
  const archived = matchIn(environments.filter((environment) => environment.status === "archived"));
  if (archived === "ambiguous") return { kind: "ambiguous-archived" };
  if (archived !== undefined) return { kind: "archived", environment: archived };
  return { kind: "missing" };
}

/**
 * Brings an Xwing environment's repository work from a linked machine to this one: each
 * repository's branch, unpushed commits and uncommitted edits, rebuilt in one new Xwing
 * environment here. This machine calls the other over its own link, and nothing is pushed to
 * any remote.
 */
export class XwingEnvironmentPull extends Context.Service<
  XwingEnvironmentPull,
  {
    /**
     * Pulls `xwingEnvironment` (its number, id or name) from `source` into an unbound Xwing
     * environment here, edits left uncommitted. Needs this machine's full-access link to
     * `source`. A retry of a partial pull finishes it in the same environment.
     */
    readonly pull: (input: {
      readonly source: EnvironmentId;
      readonly xwingEnvironment: string;
    }) => Effect.Effect<XwingEnvironmentPullResult, OrchestratorMcpFailure>;
    /**
     * For a linked machine that pulls from this one: captures each repository of
     * `xwingEnvironment` whose identity is in `repositories`, without touching its checkout, and
     * offers each bundle for one download by that link. Needs a link paired with full access.
     */
    readonly capture: (
      input: {
        readonly xwingEnvironment: string;
        readonly repositoryKeys?: ReadonlyArray<string>;
      },
      origin: OrchestrationV2LinkOrigin,
    ) => Effect.Effect<XwingEnvironmentCapture, OrchestratorMcpFailure>;
    /**
     * Captures, untouched, each repository of the environment in `<environmentsRoot>/<folder>`
     * for a handoff: its bundle, kept in the caller's scope, and whether it holds work. A checkout
     * whose real path or Git top level leaves `environmentsRoot` is skipped. Null when none is there.
     */
    readonly collect: (input: {
      readonly environmentsRoot: string;
      readonly folder: string;
    }) => Effect.Effect<CollectedEnvironment | null, never, Scope.Scope>;
    /**
     * Rebuilds an environment a handoff from `source` carried in one new Xwing environment here,
     * bound to no thread, taking each repository's bundle with `bundleOf`. Never fails: what did
     * not land is reported per repository. A retry of a partial rebuild finishes it in the same
     * environment.
     */
    readonly land: (input: {
      readonly source: EnvironmentId;
      readonly label: string;
      readonly sibling: ThreadHandoffSibling;
      readonly bundleOf: (
        blob: ThreadHandoffBlob,
      ) => Effect.Effect<string, OrchestratorMcpFailure, Scope.Scope>;
    }) => Effect.Effect<XwingEnvironmentPullResult>;
  }
>()("weave/peer/XwingEnvironmentPull") {}

/** One repository of an environment this machine captured for a handoff. */
export interface CollectedRepository {
  readonly name: string;
  readonly repositoryKey: string | null;
  readonly captured?: {
    readonly tip: string;
    readonly branch: string | null;
    readonly snapshot: boolean;
    /** It holds unpushed commits or uncommitted edits. */
    readonly live: boolean;
    readonly packed: HandoffBlobs.PackedBlob;
  };
  /** Why its work could not be captured. */
  readonly problem?: string;
}

export interface CollectedExtra {
  readonly packed: HandoffBlobs.PackedBlob;
  readonly filtered: ReadonlyArray<string>;
}

export interface CollectedEnvironment {
  readonly xwingEnvironmentId: XwingEnvironmentId;
  readonly number?: number;
  readonly name: string;
  readonly repositories: ReadonlyArray<CollectedRepository>;
  readonly evidence?: CollectedExtra;
  readonly scratch?: CollectedExtra;
}

/** An archive of env-owned `.evidence` or `.scratch/` files ready to download/take and publish. */
interface IncomingExtra {
  readonly filtered: ReadonlyArray<string>;
  readonly archive: Effect.Effect<
    string,
    OrchestratorMcpFailure | PlatformError.PlatformError,
    Scope.Scope
  >;
}

/** A repository a rebuild may import, with the effect that yields its bundle when it does. */
interface IncomingRepository {
  readonly name: string;
  readonly repositoryKey: string | null;
  readonly problem?: string;
  readonly workspace?: WorkspaceTransfer.IncomingWorkspace & {
    readonly bundle: Effect.Effect<
      string,
      OrchestratorMcpFailure | PlatformError.PlatformError,
      Scope.Scope
    >;
  };
}

type LocalRepository = {
  readonly projectId: ProjectId;
  readonly topLevel: string;
  readonly commonDir: string;
  readonly remote: string;
};

const make = Effect.gen(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const links = yield* PeerLinks.PeerLinks;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
  const evidence = yield* EvidenceTransfer.EvidenceTransfer;
  const blobs = yield* HandoffBlobs.HandoffBlobs;
  const xwing = yield* XwingEnvironments.XwingEnvironments;
  const lifecycle = yield* DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const config = yield* ServerConfig.ServerConfig;
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { repositoryOf } = yield* makeGitCheckoutLookup;
  const locks = yield* KeyedLock.make<string>();

  const recordsDirectory = path.join(config.stateDir, "xwing-pulls");
  const recordFile = (key: string) => path.join(recordsDirectory, `${sha256Of(key)}.json`);
  const recordUnavailable = () =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "This machine could not save the pull's progress. Try again.",
    });
  const readRecord = (key: string) =>
    fileSystem.readFileString(recordFile(key)).pipe(
      Effect.map((text) => Option.getOrNull(decodePullRecord(text))),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
      Effect.mapError(recordUnavailable),
    );
  // Written whole and renamed into place, so a reader sees the old record or the new one.
  const writeRecord = Effect.fn("XwingEnvironmentPull.writeRecord")(function* (
    key: string,
    record: typeof PullRecord.Type,
  ) {
    yield* fileSystem.makeDirectory(recordsDirectory, { recursive: true, mode: 0o700 });
    const file = recordFile(key);
    const partial = `${file}.${NodeCrypto.randomBytes(6).toString("hex")}.part`;
    yield* fileSystem
      .writeFileString(partial, encodePullRecord(record), { mode: 0o600 })
      .pipe(
        Effect.andThen(fileSystem.rename(partial, file)),
        Effect.ensuring(fileSystem.remove(partial, { force: true }).pipe(Effect.ignore)),
      );
  }, Effect.mapError(recordUnavailable));

  /** Captures one repository without touching its checkout; the bundle stays in the caller's scope. */
  const packRepository = Effect.fn("XwingEnvironmentPull.packRepository")(function* (
    found: XwingEnvironmentSummary,
    repository: XwingEnvironmentSummary["repositories"][number],
    identity: NonNullable<Effect.Success<ReturnType<typeof repositoryIdentities.resolve>>>,
  ) {
    const captured = yield* transfer.capture({
      cwd: repository.path,
      remote: repositoryGroupingRemoteOf(identity),
      sourceThreadId: `xwing-pull:${found.id}:${repository.name}`,
    });
    const packed = yield* blobs.pack(fileSystem.stream(captured.bundlePath));
    return { captured, packed };
  });

  const captureRepository = Effect.fn("XwingEnvironmentPull.captureRepository")(function* (
    found: XwingEnvironmentSummary,
    repository: XwingEnvironmentSummary["repositories"][number],
    wanted: ReadonlySet<string>,
    taken: Set<string>,
    owner: string,
  ) {
    if (!repository.present) {
      return { name: repository.name, repositoryKey: null, problem: "Its checkout is missing." };
    }
    const identity = yield* repositoryIdentities.resolve(repository.path);
    const repositoryKey = identity === null ? null : repositoryGroupingKeyOf(identity);
    if (identity === null || repositoryKey === null || !wanted.has(repositoryKey)) {
      return { name: repository.name, repositoryKey };
    }
    if (taken.has(repositoryKey)) {
      return {
        name: repository.name,
        repositoryKey,
        problem: "Another repository in this environment is a copy of the same repository.",
      };
    }
    taken.add(repositoryKey);
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const { captured, packed } = yield* packRepository(found, repository, identity);
        const offered = yield* blobs.offer({
          file: packed.path,
          sizeBytes: packed.sizeBytes,
          sha256: packed.sha256,
          owner,
        });
        return {
          name: repository.name,
          repositoryKey,
          workspace: {
            tip: captured.tip,
            branch: captured.branch,
            snapshot: captured.snapshot,
            download: {
              relativeUrl: offered.relativeUrl,
              sizeBytes: packed.sizeBytes,
              sha256: packed.sha256,
            },
          },
        } satisfies XwingEnvironmentCapturedRepository;
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          name: repository.name,
          repositoryKey,
          problem: messageOf(error, "Its work could not be read."),
        }),
      ),
    );
  });

  const packEnvironmentExtras = Effect.fn("XwingEnvironmentPull.packEnvironmentExtras")(function* (
    found: Pick<XwingEnvironmentSummary, "id" | "rootPath">,
  ) {
    const compress = (packed: EvidenceTransfer.PackedEvidence | null) =>
      packed === null || packed.path === null
        ? Effect.undefined
        : blobs.pack(fileSystem.stream(packed.path)).pipe(
            Effect.map((compressed): CollectedExtra => ({
              packed: compressed,
              filtered: EvidenceTransfer.listedPaths(packed.filtered),
            })),
            Effect.orElseSucceed(() => undefined),
          );
    const packedEvidence = yield* evidence
      .pack([`xwing/envs/${found.id}`])
      .pipe(Effect.orElseSucceed(() => null));
    const packedScratch = yield* evidence
      .packScratch(found.rootPath)
      .pipe(Effect.orElseSucceed(() => null));
    const envEvidence = yield* compress(packedEvidence);
    const envScratch = yield* compress(packedScratch);
    return {
      ...(envEvidence === undefined ? {} : { evidence: envEvidence }),
      ...(envScratch === undefined ? {} : { scratch: envScratch }),
    };
  });

  const capture: XwingEnvironmentPull["Service"]["capture"] = Effect.fn(
    "XwingEnvironmentPull.capture",
  )(function* (input, origin) {
    const here = (yield* environment.getDescriptor).label;
    if (origin.access !== "full-access") {
      return yield* refused(
        `${here} sends an Xwing environment only over a link paired with full access.`,
      );
    }
    // An older puller sends keys that can name a fork by its upstream.
    if (input.repositoryKeys === undefined) return yield* updateFirst("this machine");
    if (input.repositoryKeys.length > MAX_PULL_REPOSITORIES) {
      return yield* refused(`A pull asks for at most ${MAX_PULL_REPOSITORIES} repositories.`);
    }
    const environments = yield* xwing
      .list()
      .pipe(Effect.mapError(() => refused(`Xwing on ${here} could not list its environments.`)));
    const match = findEnvironment(environments, input.xwingEnvironment);
    if (match.kind === "ambiguous") {
      return yield* refused(
        `Several Xwing environments on ${here} are named '${input.xwingEnvironment}'. Name one by its number.`,
      );
    }
    if (match.kind === "ambiguous-archived") {
      return yield* refused(
        `Several archived Xwing environments on ${here} are named '${input.xwingEnvironment}'. Restore one on ${here} first, then pull it by number.`,
      );
    }
    if (match.kind === "archived") {
      const archived = match.environment;
      return yield* refused(
        `Xwing environment ${archived.number ?? archived.id} (${peerText(archived.name)}) on ${here} is archived, so its worktrees are dehydrated and cannot be pulled directly. Restore it on ${here} first, then pull again.`,
      );
    }
    if (match.kind === "missing") {
      return yield* refused(
        `${here} has no active Xwing environment '${input.xwingEnvironment}'. List them with weave_xwing_environment_list and this environmentId.`,
      );
    }
    const found = match.environment;
    const wanted = new Set(input.repositoryKeys);
    const taken = new Set<string>();
    const repositories = yield* Effect.forEach(found.repositories, (repository) =>
      captureRepository(found, repository, wanted, taken, origin.sessionId),
    );
    const offerExtra = (extra: CollectedExtra | undefined) =>
      extra === undefined
        ? Effect.undefined
        : blobs
            .offer({
              file: extra.packed.path,
              sizeBytes: extra.packed.sizeBytes,
              sha256: extra.packed.sha256,
              owner: origin.sessionId,
            })
            .pipe(
              Effect.map((offered) => ({
                download: {
                  relativeUrl: offered.relativeUrl,
                  sizeBytes: extra.packed.sizeBytes,
                  sha256: extra.packed.sha256,
                },
                filtered: [...extra.filtered],
              })),
              Effect.orElseSucceed(() => undefined),
            );
    const extras = yield* Effect.scoped(
      Effect.gen(function* () {
        const packed = yield* packEnvironmentExtras(found);
        const offeredEvidence = yield* offerExtra(packed.evidence);
        const offeredScratch = yield* offerExtra(packed.scratch);
        return {
          ...(offeredEvidence === undefined ? {} : { evidence: offeredEvidence }),
          ...(offeredScratch === undefined ? {} : { scratch: offeredScratch }),
        };
      }),
    );
    return {
      xwingEnvironmentId: found.id,
      ...(found.number === undefined ? {} : { number: found.number }),
      name: found.name,
      repositories,
      ...extras,
    };
  });

  const collect: XwingEnvironmentPull["Service"]["collect"] = Effect.fn(
    "XwingEnvironmentPull.collect",
  )(function* (input) {
    const real = (target: string) =>
      fileSystem.realPath(target).pipe(Effect.orElseSucceed(() => null));
    const root = yield* real(input.environmentsRoot);
    const folder = yield* real(path.join(input.environmentsRoot, input.folder));
    const inside = (target: string | null): target is string =>
      root !== null && target !== null && target.startsWith(`${root}${path.sep}`);
    if (!inside(folder)) return null;
    let found: XwingEnvironmentSummary | undefined;
    for (const environment of yield* xwing.list().pipe(Effect.orElseSucceed(() => []))) {
      if (environment.status === "active" && (yield* real(environment.rootPath)) === folder) {
        found = environment;
        break;
      }
    }
    if (found === undefined) return null;
    const environment = found;
    const repositories = yield* Effect.forEach(environment.repositories, (repository) =>
      Effect.gen(function* () {
        const name = repository.name;
        if (!repository.present) {
          return { name, repositoryKey: null, problem: "Its checkout is missing." };
        }
        const topLevel = (yield* repositoryOf(repository.path))?.topLevel ?? null;
        if (!inside(yield* real(repository.path)) || !inside(topLevel)) {
          return {
            name,
            repositoryKey: null,
            problem: "Its checkout is outside the Xwing environments folder.",
          };
        }
        const identity = yield* repositoryIdentities.resolve(repository.path);
        const repositoryKey = identity === null ? null : repositoryGroupingKeyOf(identity);
        if (identity === null || repositoryKey === null) {
          return { name, repositoryKey, problem: "It has no Git remote." };
        }
        const packed = yield* packRepository(environment, repository, identity).pipe(Effect.result);
        if (packed._tag === "Failure") {
          return {
            name,
            repositoryKey,
            problem: messageOf(packed.failure, "Its work could not be read."),
          };
        }
        const { captured } = packed.success;
        return {
          name,
          repositoryKey,
          captured: {
            tip: captured.tip,
            branch: captured.branch,
            snapshot: captured.snapshot,
            live: captured.snapshot || captured.unpushedCommits,
            packed: packed.success.packed,
          },
        } satisfies CollectedRepository;
      }),
    );
    const extras = yield* packEnvironmentExtras({ id: environment.id, rootPath: folder });
    return {
      xwingEnvironmentId: environment.id,
      ...(environment.number === undefined ? {} : { number: environment.number }),
      name: environment.name,
      repositories,
      ...extras,
    } satisfies CollectedEnvironment;
  });

  /**
   * Downloads one offered bundle from the machine that offered it, checking the size and hash of
   * its compressed bytes, and returns the path of the bundle decompressed within its size limit.
   */
  const download = Effect.fn("XwingEnvironmentPull.download")(function* (
    peerUrl: string,
    offered: NonNullable<XwingEnvironmentCapturedRepository["workspace"]>["download"],
    label: string,
    what = "this repository",
  ) {
    const failed = (detail: string) =>
      refused(`Could not download ${what} from ${label} (${detail}). Try again.`);
    const url = URL.parse(offered.relativeUrl, peerUrl);
    if (
      url === null ||
      url.origin !== new URL(peerUrl).origin ||
      !url.pathname.startsWith(`${HandoffBlobs.HANDOFF_BLOB_ROUTE_PREFIX}/`)
    ) {
      return yield* failed("an unexpected download address");
    }
    if (
      !Number.isInteger(offered.sizeBytes) ||
      offered.sizeBytes < 1 ||
      offered.sizeBytes > WorkspaceTransfer.WORKSPACE_BUNDLE_MAX_BYTES ||
      !SHA256.test(offered.sha256)
    ) {
      return yield* failed("an invalid size or hash");
    }
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-xwing-pull-" });
    const target = path.join(directory, "workspace.bundle.zst");
    const hash = NodeCrypto.createHash("sha256");
    let received = 0;
    yield* Effect.gen(function* () {
      const response = yield* httpClient
        .execute(HttpClientRequest.get(url.href))
        .pipe(Effect.mapError(() => failed("the download did not start")));
      if (response.status !== 200) return yield* failed(`HTTP ${response.status}`);
      yield* Stream.run(
        response.stream.pipe(
          Stream.takeWhile((chunk) => {
            received += chunk.byteLength;
            return received <= offered.sizeBytes;
          }),
          Stream.tap((chunk) => Effect.sync(() => hash.update(chunk))),
        ),
        fileSystem.sink(target, { flag: "wx", mode: 0o600 }),
      ).pipe(Effect.mapError(() => failed("the download did not finish")));
    }).pipe(
      // The link's token is in the path, so it goes only where the other machine issued it,
      // and never into a span.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.timeoutOrElse({
        duration: DOWNLOAD_TIMEOUT,
        orElse: () => Effect.fail(failed(`it took longer than ${DOWNLOAD_TIMEOUT}`)),
      }),
    );
    if (received !== offered.sizeBytes) return yield* failed("not the size it was offered at");
    if (hash.digest("hex") !== offered.sha256) {
      return yield* failed("not the sha256 it was offered with");
    }
    return yield* blobs
      .unpack(target, WorkspaceTransfer.WORKSPACE_BUNDLE_MAX_BYTES)
      .pipe(Effect.mapError(() => failed("not a bundle within the size limit")));
  });

  /**
   * The repository behind each project here, by grouping key. Projects inside one repository share
   * it; separate clones of one repository make it ambiguous, since a pull cannot choose.
   */
  const localRepositories = Effect.fn("XwingEnvironmentPull.localRepositories")(function* () {
    const shells = yield* projects
      .listShells()
      .pipe(Effect.mapError(() => refused("This machine's projects could not be read.")));
    const local = new Map<string, LocalRepository | "ambiguous">();
    for (const shell of shells) {
      if (shell.archivedAt != null) continue;
      const identity = yield* repositoryIdentities.resolve(shell.workspaceRoot);
      if (identity === null) continue;
      const repository = yield* repositoryOf(shell.workspaceRoot);
      if (repository === null) continue;
      const key = repositoryGroupingKeyOf(identity);
      const known = local.get(key);
      if (known === undefined) {
        local.set(key, {
          projectId: shell.id,
          topLevel: repository.topLevel,
          commonDir: repository.commonDir,
          remote: repositoryGroupingRemoteOf(identity),
        });
      } else if (known !== "ambiguous" && known.commonDir !== repository.commonDir) {
        local.set(key, "ambiguous");
      }
    }
    if (local.size > MAX_PULL_REPOSITORIES) {
      return yield* refused(
        `This machine has projects for more than ${MAX_PULL_REPOSITORIES} repositories, more than one pull can match.`,
      );
    }
    return local;
  });

  /** The environment's checkout of `local`'s repository, from Xwing's catalog. */
  const checkoutIn = Effect.fn("XwingEnvironmentPull.checkoutIn")(function* (
    xwingEnvironmentId: string,
    local: LocalRepository,
  ) {
    const found = (yield* xwing.list()).find(
      (entry) => entry.id === xwingEnvironmentId && entry.status === "active",
    );
    if (found === undefined) return { environment: undefined, root: undefined };
    for (const repository of found.repositories) {
      if (!repository.present) continue;
      if ((yield* repositoryOf(repository.sourcePath))?.commonDir === local.commonDir) {
        return { environment: found, root: path.resolve(repository.path) };
      }
    }
    return { environment: found, root: undefined };
  });

  const currentBranch = (root: string) =>
    git
      .execute({
        operation: "XwingEnvironmentPull.currentBranch",
        cwd: root,
        args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
        allowNonZeroExit: true,
      })
      .pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)));

  const rebuild = Effect.fn("XwingEnvironmentPull.rebuild")(function* (input: {
    readonly source: EnvironmentId;
    readonly label: string;
    readonly local: ReadonlyMap<string, LocalRepository | "ambiguous">;
    readonly captured: Omit<XwingEnvironmentCapture, "repositories" | "evidence" | "scratch"> & {
      readonly repositories: ReadonlyArray<IncomingRepository>;
      readonly evidence?: IncomingExtra;
      readonly scratch?: IncomingExtra;
    };
  }) {
    const { captured, label } = input;
    const recordKey = `${input.source}\n${captured.xwingEnvironmentId}`;
    const earlier = yield* readRecord(recordKey);
    const resuming = earlier !== null && !earlier.complete;
    const generation =
      earlier === null ? 1 : resuming ? earlier.generation : earlier.generation + 1;
    const planned = new Map<string, PlannedRepository>(
      resuming ? Object.entries(earlier.repositories) : [],
    );
    let environmentId = resuming ? earlier.environmentId : null;
    let savedEvidence = resuming ? earlier.evidence : undefined;
    let savedScratch = resuming ? earlier.scratch : undefined;
    const save = (complete: boolean) =>
      writeRecord(recordKey, {
        version: 2,
        generation,
        complete,
        environmentId,
        repositories: Object.fromEntries(planned),
        ...(savedEvidence === undefined ? {} : { evidence: savedEvidence }),
        ...(savedScratch === undefined ? {} : { scratch: savedScratch }),
      });
    const launchKey = `xwing-pull:${input.source}:${captured.xwingEnvironmentId}:${generation}`;
    const sourceName = peerText(captured.name);
    const title = `${sourceName} (from ${label})`;
    // Named as soon as Xwing prepares it, so a later failure still reports where work landed.
    const result: { environment?: NonNullable<XwingEnvironmentPullResult["environment"]> } = {};
    const noteEnvironment = (found: XwingEnvironmentSummary | XwingEnvironmentId) => {
      if (typeof found !== "string") {
        result.environment = {
          xwingEnvironmentId: found.id,
          ...(found.number === undefined ? {} : { number: found.number }),
          name: found.name,
        };
      } else if (result.environment?.xwingEnvironmentId !== found) {
        result.environment = { xwingEnvironmentId: found };
      }
    };

    /** Whether a checkout is on the plan's branch and holds exactly the pulled work. */
    const holdsPlan = Effect.fn("XwingEnvironmentPull.holdsPlan")(function* (
      root: string,
      plan: PlannedRepository,
    ) {
      if ((yield* currentBranch(root)) !== plan.branch) return false;
      const content = yield* transfer.inspectCheckout({
        worktreePath: root,
        commit: plan.commit,
        snapshot: plan.restoreSnapshot,
      });
      return content === (plan.restoreSnapshot === null ? "clean" : "snapshot");
    });

    const pullRepository = Effect.fn("XwingEnvironmentPull.pullRepository")(function* (
      name: string,
      identity: string,
      workspace: NonNullable<IncomingRepository["workspace"]>,
      local: LocalRepository,
    ) {
      let plan = planned.get(identity);
      // A plan answers only for the work it was made from.
      const samePlan =
        plan !== undefined &&
        plan.tip === workspace.tip &&
        plan.projectId === local.projectId &&
        (plan.sourceBranch === undefined || plan.sourceBranch === workspace.branch) &&
        (plan.snapshot === undefined || plan.snapshot === workspace.snapshot);
      if (plan?.landed === true && !samePlan) {
        return {
          name,
          status: "failed",
          reason: `Its work changed on ${label} after an earlier attempt checked it out here, so that checkout was left as it is. Pull again to copy the newer work.`,
        } satisfies XwingEnvironmentPullRepository;
      }
      if (plan?.landed === true) {
        const earlierCheckout =
          environmentId === null ? undefined : yield* checkoutIn(environmentId, local);
        if (earlierCheckout?.root === undefined || earlierCheckout.environment === undefined) {
          return {
            name,
            status: "failed",
            reason:
              "An earlier attempt checked it out, but that checkout is gone from this machine. Pull again to copy it into a new environment.",
          } satisfies XwingEnvironmentPullRepository;
        }
        noteEnvironment(earlierCheckout.environment);
        if (yield* holdsPlan(earlierCheckout.root, plan)) {
          return pulledFrom(name, identity, plan, earlierCheckout.root);
        }
        return {
          name,
          status: "skipped",
          reason: `It landed at ${earlierCheckout.root} earlier but has changed since, so this pull left it as it is.`,
        } satisfies XwingEnvironmentPullRepository;
      }
      if (plan === undefined || !samePlan) {
        const bundle = yield* workspace.bundle;
        const imported = yield* transfer.import({
          repositoryPath: local.topLevel,
          remote: local.remote,
          threadId: `${launchKey}:${identity}`,
          bundlePath: bundle,
          workspace: { tip: workspace.tip, branch: workspace.branch, snapshot: workspace.snapshot },
          peerLabel: label,
          unnamedBranch: `${WORKTREE_BRANCH_PREFIX}/${sanitizeBranchFragment(sourceName).slice(0, 40)}-${sha256Of(launchKey).slice(0, 8)}`,
        });
        plan = {
          tip: workspace.tip,
          sourceBranch: workspace.branch,
          snapshot: workspace.snapshot,
          projectId: local.projectId,
          branch: imported.checkout.branch,
          commit: imported.commit,
          restoreSnapshot: imported.restoreSnapshot,
          renamedFrom: imported.renamedFrom,
          landed: false,
        };
        planned.set(identity, plan);
        yield* save(false);
      }
      let targetId = environmentId;
      if (targetId === null) {
        const prepared = yield* lifecycle.prepareLaunch({
          projectId: plan.projectId,
          launchKey,
          title,
          branch: plan.branch,
          baseRef: plan.commit,
          startFromOrigin: false,
          baseIsCommit: true,
        });
        targetId = prepared.xwingEnvironmentId;
        environmentId = targetId;
        noteEnvironment(targetId);
        yield* save(false);
      } else if ((yield* checkoutIn(targetId, local)).root === undefined) {
        // The pull's own environment, by the id it recorded, never one found by name.
        const attached = yield* lifecycle.attach({
          xwingEnvironmentId: targetId,
          projectId: plan.projectId,
          branch: plan.branch,
          base: plan.commit,
        });
        if (attached.failure !== null) return yield* refused(attached.failure.message);
      }
      const checkout = yield* checkoutIn(targetId, local);
      if (checkout.environment !== undefined) noteEnvironment(checkout.environment);
      const environmentName = result.environment?.number ?? targetId;
      if (checkout.root === undefined) {
        return yield* refused(
          `Xwing environment ${environmentName} here has no checkout of this repository.`,
        );
      }
      const root = checkout.root;
      const branch = yield* currentBranch(root);
      if (branch !== plan.branch) {
        return yield* refused(
          `The checkout at ${root} is on ${branch === null ? "no branch" : `'${branch}'`}, not the pulled branch '${plan.branch}', so nothing was restored there. Save any local edits there, then delete Xwing environment ${environmentName} here and pull again.`,
        );
      }
      const content = yield* transfer.inspectCheckout({
        worktreePath: root,
        commit: plan.commit,
        snapshot: plan.restoreSnapshot,
      });
      if (content === "other") {
        return yield* refused(
          `The checkout at ${root} holds other work, so the pulled edits were not restored there. Save any local edits there, then delete Xwing environment ${environmentName} here and pull again.`,
        );
      }
      if (content === "clean" && plan.restoreSnapshot !== null) {
        yield* transfer.restoreSnapshot({ worktreePath: root, snapshot: plan.restoreSnapshot });
      }
      planned.set(identity, { ...plan, landed: true });
      yield* save(false);
      return pulledFrom(name, identity, plan, root);
    });

    const identities = new Map<string, Array<string>>();
    for (const repository of captured.repositories) {
      if (repository.repositoryKey === null) continue;
      identities.set(repository.repositoryKey, [
        ...(identities.get(repository.repositoryKey) ?? []),
        peerText(repository.name),
      ]);
    }
    // A retry finishes only in the environment the pull recorded, never in a second one.
    const recorded =
      environmentId === null
        ? undefined
        : (yield* xwing
            .list()
            .pipe(
              Effect.mapError(() => refused("Xwing could not list this machine's environments.")),
            )).find((entry) => entry.id === environmentId);
    const unusable =
      environmentId === null || recorded?.status === "active"
        ? null
        : recorded === undefined
          ? `Xwing environment ${environmentId}, which an earlier attempt of this pull made, is gone from this machine, so nothing was pulled. Pull again to copy it into a new environment.`
          : `Xwing environment ${recorded.number ?? environmentId}, which an earlier attempt of this pull made, is archived, so nothing was pulled. Restore it, then pull again to finish.`;
    const repositories: Array<XwingEnvironmentPullRepository> = [];
    // Only a failure while rebuilding here keeps the pull open for a retry to finish; a gone
    // environment closes it, so the next pull starts a new one.
    let complete = recorded?.status !== "archived";
    for (const repository of captured.repositories) {
      const name = peerText(repository.name);
      const copies =
        repository.repositoryKey === null ? [] : (identities.get(repository.repositoryKey) ?? []);
      const local =
        repository.repositoryKey === null ? undefined : input.local.get(repository.repositoryKey);
      // Only work in a repository this machine asked for is imported, into that repository.
      if (repository.workspace !== undefined && local === undefined) {
        repositories.push({
          name,
          status: "failed",
          reason: `${label} sent it as a repository this machine did not ask for, so nothing was imported.`,
        });
      } else if (copies.length > 1) {
        repositories.push({
          name,
          status: "failed",
          reason: `${copies.join(", ")} on ${label} are copies of one repository and would share one checkout here, so none of them was pulled.`,
        });
      } else if (local === "ambiguous") {
        repositories.push({
          name,
          status: "failed",
          reason:
            "Several projects on this machine are separate clones of this repository, so the pull cannot choose one. Archive the ones you do not want, then pull again.",
        });
      } else if (repository.workspace === undefined || local === undefined) {
        repositories.push({
          name,
          status: repository.problem === undefined ? "skipped" : "failed",
          reason:
            repository.problem === undefined
              ? "No project on this machine matches this repository. Add it as a project here to pull it."
              : `${label} could not send it: ${peerText(repository.problem)}`,
        });
      } else if (unusable !== null) {
        repositories.push({ name, status: "failed", reason: unusable });
      } else {
        const pulled = yield* Effect.scoped(
          pullRepository(name, repository.repositoryKey!, repository.workspace, local),
        ).pipe(Effect.result);
        if (pulled._tag === "Success") {
          repositories.push(pulled.success);
        } else {
          complete = false;
          repositories.push({
            name,
            status: "failed",
            reason: messageOf(pulled.failure, "Its work could not be rebuilt here."),
          });
        }
      }
    }
    if (environmentId !== null && unusable === null) {
      const targetEnvId = environmentId;
      if (captured.evidence !== undefined && savedEvidence === undefined) {
        const incomingEvidence = captured.evidence;
        const published = yield* Effect.scoped(
          Effect.gen(function* () {
            const archive = yield* incomingEvidence.archive;
            const staged = yield* evidence.stage(archive, {
              envIdRemap: new Map([[captured.xwingEnvironmentId, targetEnvId]]),
            });
            const merged = yield* evidence.publish(staged);
            return {
              merged: merged.merged,
              skipped: [...EvidenceTransfer.listedPaths(merged.skipped)],
              filtered: [
                ...EvidenceTransfer.listedPaths([...incomingEvidence.filtered, ...staged.filtered]),
              ],
            } satisfies XwingEnvironmentTransferReceipt;
          }),
        ).pipe(Effect.result);
        if (published._tag === "Success") {
          savedEvidence = published.success;
        } else {
          complete = false;
          yield* Effect.logWarning("xwing-environment-pull.evidence-failed", {
            source: input.source,
            sourceEnvironmentId: captured.xwingEnvironmentId,
            destinationEnvironmentId: targetEnvId,
          });
        }
      }
      if (captured.scratch !== undefined && savedScratch === undefined) {
        const incomingScratch = captured.scratch;
        const destEnv = (yield* xwing.list().pipe(Effect.orElseSucceed(() => []))).find(
          (entry) => entry.id === targetEnvId && entry.status === "active",
        );
        if (destEnv === undefined) {
          complete = false;
        } else {
          const published = yield* Effect.scoped(
            Effect.gen(function* () {
              const archive = yield* incomingScratch.archive;
              const staged = yield* evidence.stageScratch(archive, destEnv.rootPath);
              const merged = yield* evidence.publishScratch(staged);
              return {
                merged: merged.merged,
                skipped: [...EvidenceTransfer.listedPaths(merged.skipped)],
                filtered: [
                  ...EvidenceTransfer.listedPaths([
                    ...incomingScratch.filtered,
                    ...staged.filtered,
                  ]),
                ],
              } satisfies XwingEnvironmentTransferReceipt;
            }),
          ).pipe(Effect.result);
          if (published._tag === "Success") {
            savedScratch = published.success;
          } else {
            complete = false;
            yield* Effect.logWarning("xwing-environment-pull.scratch-failed", {
              source: input.source,
              sourceEnvironmentId: captured.xwingEnvironmentId,
              destinationEnvironmentId: targetEnvId,
            });
          }
        }
      }
    }
    yield* save(complete);
    return {
      source: {
        xwingEnvironmentId: captured.xwingEnvironmentId,
        ...(captured.number === undefined ? {} : { number: captured.number }),
        name: sourceName,
      },
      ...(result.environment === undefined ? {} : { environment: result.environment }),
      repositories,
      ...(savedEvidence === undefined ? {} : { evidence: savedEvidence }),
      ...(savedScratch === undefined ? {} : { scratch: savedScratch }),
    } satisfies XwingEnvironmentPullResult;
  });

  const pull: XwingEnvironmentPull["Service"]["pull"] = Effect.fn("XwingEnvironmentPull.pull")(
    function* (input) {
      if (!(yield* links.enabled)) {
        return yield* refused(
          "Linked environments is off on this machine. Turn it on in Settings → Labs, then link this machine to the other one with full access.",
        );
      }
      if (input.source === (yield* environment.getEnvironmentId)) {
        return yield* refused(
          "That is this machine. Name the linked machine that has the Xwing environment.",
        );
      }
      const link = yield* links.get(input.source).pipe(Effect.mapError(unavailable));
      if (Option.isNone(link)) {
        return yield* refused(
          `This machine has no link to ${input.source}. Link this machine to it with full access, then try again.`,
        );
      }
      const label = peerText(link.value.label);
      if (link.value.access !== "full-access") {
        return yield* refused(
          `This machine's link to ${label} is not paired with full access, which pulling an Xwing environment needs. Link this machine to ${label} again with full access.`,
        );
      }
      const resolved = yield* links
        .resolve(input.source)
        .pipe(Effect.mapError((error) => refused(error.message)));
      if (resolved.capabilities.xwingEnvironmentPull !== true) {
        return yield* refused(
          `${label} runs an older version that cannot send Xwing environments. Update it, then try again.`,
        );
      }
      yield* requireForkAwarePeer(resolved);
      const local = yield* localRepositories();
      const captured = yield* peer.call({
        environmentId: input.source,
        tool: CAPTURE_TOOL,
        arguments: { xwingEnvironment: input.xwingEnvironment, repositoryKeys: [...local.keys()] },
        limits: { runtimeMode: "full-access", interactionMode: "default" },
        success: XwingEnvironmentCapture,
      });
      return yield* locks.withLock(
        `${input.source}\n${captured.xwingEnvironmentId}`,
        rebuild({
          source: input.source,
          label,
          local,
          captured: {
            xwingEnvironmentId: captured.xwingEnvironmentId,
            ...(captured.number === undefined ? {} : { number: captured.number }),
            name: captured.name,
            repositories: captured.repositories.map(({ workspace, ...repository }) =>
              workspace === undefined
                ? repository
                : {
                    ...repository,
                    workspace: {
                      tip: workspace.tip,
                      branch: workspace.branch,
                      snapshot: workspace.snapshot,
                      bundle: download(resolved.url, workspace.download, label),
                    },
                  },
            ),
            ...(captured.evidence === undefined
              ? {}
              : {
                  evidence: {
                    filtered: captured.evidence.filtered,
                    archive: download(
                      resolved.url,
                      captured.evidence.download,
                      label,
                      "the environment's evidence",
                    ),
                  },
                }),
            ...(captured.scratch === undefined
              ? {}
              : {
                  scratch: {
                    filtered: captured.scratch.filtered,
                    archive: download(
                      resolved.url,
                      captured.scratch.download,
                      label,
                      "the environment's scratch folder",
                    ),
                  },
                }),
          },
        }),
      );
    },
  );

  const land: XwingEnvironmentPull["Service"]["land"] = Effect.fn("XwingEnvironmentPull.land")(
    function* (input) {
      const { sibling, label } = input;
      const source = {
        xwingEnvironmentId: sibling.xwingEnvironmentId,
        ...(sibling.number === undefined ? {} : { number: sibling.number }),
        name: peerText(sibling.name),
      };
      const failedAll = (error: unknown): XwingEnvironmentPullResult => ({
        source,
        repositories: sibling.repositories.map((repository) => ({
          name: peerText(repository.name),
          status: "failed",
          reason: messageOf(error, "Its work could not be rebuilt here."),
        })),
      });
      return yield* Effect.gen(function* () {
        const local = yield* localRepositories();
        // The source sends every repository with work; one with no project here only says so.
        const repositories = sibling.repositories.map(
          ({ bundle, repositoryKey, ...repository }): IncomingRepository =>
            local.has(repositoryKey)
              ? {
                  name: repository.name,
                  repositoryKey,
                  workspace: {
                    tip: repository.tip,
                    branch: repository.branch,
                    snapshot: repository.snapshot,
                    bundle: input.bundleOf(bundle),
                  },
                }
              : { name: repository.name, repositoryKey },
        );
        return yield* locks.withLock(
          `${input.source}\n${sibling.xwingEnvironmentId}`,
          rebuild({
            source: input.source,
            label,
            local,
            captured: {
              ...source,
              name: sibling.name,
              repositories,
              ...(sibling.evidence === undefined
                ? {}
                : {
                    evidence: {
                      filtered: sibling.evidence.filtered,
                      archive: input.bundleOf(sibling.evidence.archive),
                    },
                  }),
              ...(sibling.scratch === undefined
                ? {}
                : {
                    scratch: {
                      filtered: sibling.scratch.filtered,
                      archive: input.bundleOf(sibling.scratch.archive),
                    },
                  }),
            },
          }),
        );
      }).pipe(Effect.catch((error) => Effect.succeed(failedAll(error))));
    },
  );

  return XwingEnvironmentPull.of({ pull, capture, collect, land });
});

const pulledFrom = (
  name: string,
  repositoryKey: string,
  plan: PlannedRepository,
  worktreePath: string,
) =>
  ({
    name,
    status: "pulled",
    projectId: plan.projectId,
    branch: plan.branch,
    worktreePath,
    ...(plan.renamedFrom === null ? {} : { renamedFrom: plan.renamedFrom }),
    uncommittedEdits: plan.restoreSnapshot !== null,
    repositoryKey,
    ...(plan.sourceBranch !== undefined && { sourceBranch: plan.sourceBranch }),
    tip: plan.tip,
  }) satisfies XwingEnvironmentPullRepository;

export const layer = Layer.effect(XwingEnvironmentPull, make);
