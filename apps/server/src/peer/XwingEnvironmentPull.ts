// @effect-diagnostics nodeBuiltinImport:off -- a streaming sha256 of the download has no Effect API.
import * as NodeCrypto from "node:crypto";

import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestrationV2LinkOrigin,
  type ProjectId,
  XwingEnvironmentCapture,
  type XwingEnvironmentCapturedRepository,
  type XwingEnvironmentPullRepository,
  type XwingEnvironmentPullResult,
  type XwingEnvironmentSummary,
} from "@t3tools/contracts";
import { sanitizeBranchFragment, WORKTREE_BRANCH_PREFIX } from "@t3tools/shared/git";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as HandoffBlobs from "./HandoffBlobs.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import { peerText } from "./ThreadHandoff.ts";
import * as WorkspaceTransfer from "./WorkspaceTransfer.ts";

/** The linked-only tool a pulling machine calls on the machine it pulls from. */
export const CAPTURE_TOOL = "t3_xwing_environment_capture";

const SHA256 = /^[0-9a-f]{64}$/;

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
    "DevelopmentEnvironmentCheckoutUnavailableError",
    "DevelopmentEnvironmentProjectNotFoundError",
  ].includes(String(error._tag)) &&
  "message" in error
    ? String(error.message)
    : fallback;

/** The active environment a person named by its number, id or exact name. */
function findEnvironment(
  environments: ReadonlyArray<XwingEnvironmentSummary>,
  selector: string,
): XwingEnvironmentSummary | "ambiguous" | undefined {
  const active = environments.filter((environment) => environment.status === "active");
  const exact = active.find(
    (environment) =>
      environment.id === selector ||
      (environment.number !== undefined && String(environment.number) === selector),
  );
  if (exact !== undefined) return exact;
  const named = active.filter((environment) => environment.name === selector);
  return named.length > 1 ? "ambiguous" : named[0];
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
     * Pulls `xwingEnvironment` (its number, id or name) from `source` into a new, unbound Xwing
     * environment here, edits left uncommitted. Needs this machine's full-access link to
     * `source`. Skips repositories no project here matches; a taken branch name gets the
     * handoff's `-from-<machine>-<sha>` suffix.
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
        readonly repositories: ReadonlyArray<string>;
      },
      origin: OrchestrationV2LinkOrigin,
    ) => Effect.Effect<XwingEnvironmentCapture, OrchestratorMcpFailure>;
  }
>()("t3/peer/XwingEnvironmentPull") {}

const make = Effect.gen(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const links = yield* PeerLinks.PeerLinks;
  const peer = yield* PeerMcpClient.PeerMcpClient;
  const projects = yield* ProjectService.ProjectService;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const transfer = yield* WorkspaceTransfer.WorkspaceTransfer;
  const blobs = yield* HandoffBlobs.HandoffBlobs;
  const xwing = yield* XwingEnvironments.XwingEnvironments;
  const lifecycle = yield* DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle;
  const developmentEnvironments = yield* DevelopmentEnvironments.DevelopmentEnvironments;
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  const captureRepository = Effect.fn("XwingEnvironmentPull.captureRepository")(function* (
    found: XwingEnvironmentSummary,
    repository: XwingEnvironmentSummary["repositories"][number],
    wanted: ReadonlySet<string>,
    owner: string,
  ) {
    if (!repository.present) {
      return { name: repository.name, canonicalKey: null, problem: "Its checkout is missing." };
    }
    const identity = yield* repositoryIdentities.resolve(repository.path);
    const canonicalKey = identity?.canonicalKey ?? null;
    if (identity === null || canonicalKey === null || !wanted.has(canonicalKey)) {
      return { name: repository.name, canonicalKey };
    }
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const captured = yield* transfer.capture({
          cwd: repository.path,
          remote: identity.locator.remoteName,
          sourceThreadId: `xwing-pull:${found.id}:${repository.name}`,
        });
        const offered = yield* blobs.offer({
          file: captured.bundlePath,
          sizeBytes: captured.sizeBytes,
          sha256: captured.sha256,
          owner,
        });
        return {
          name: repository.name,
          canonicalKey,
          workspace: {
            tip: captured.tip,
            branch: captured.branch,
            snapshot: captured.snapshot,
            download: {
              relativeUrl: offered.relativeUrl,
              sizeBytes: captured.sizeBytes,
              sha256: captured.sha256,
            },
          },
        } satisfies XwingEnvironmentCapturedRepository;
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed({
          name: repository.name,
          canonicalKey,
          problem: messageOf(error, "Its work could not be read."),
        }),
      ),
    );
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
    const environments = yield* xwing
      .list()
      .pipe(Effect.mapError(() => refused(`Xwing on ${here} could not list its environments.`)));
    const found = findEnvironment(environments, input.xwingEnvironment);
    if (found === "ambiguous") {
      return yield* refused(
        `Several Xwing environments on ${here} are named '${input.xwingEnvironment}'. Name one by its number.`,
      );
    }
    if (found === undefined) {
      return yield* refused(
        `${here} has no active Xwing environment '${input.xwingEnvironment}'. List them with t3_xwing_environment_list and this environmentId.`,
      );
    }
    const wanted = new Set(input.repositories);
    const repositories = yield* Effect.forEach(found.repositories, (repository) =>
      captureRepository(found, repository, wanted, origin.sessionId),
    );
    return {
      xwingEnvironmentId: found.id,
      ...(found.number === undefined ? {} : { number: found.number }),
      name: found.name,
      repositories,
    };
  });

  /** Downloads one offered bundle from the machine that offered it, checking its size and hash. */
  const download = Effect.fn("XwingEnvironmentPull.download")(function* (
    peerUrl: string,
    offered: NonNullable<XwingEnvironmentCapturedRepository["workspace"]>["download"],
    label: string,
  ) {
    const failed = (detail: string) =>
      refused(`Could not download this repository from ${label} (${detail}). Try again.`);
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
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-xwing-pull-" });
    const target = path.join(directory, "workspace.bundle");
    const response = yield* httpClient.execute(HttpClientRequest.get(url.href)).pipe(
      // The link's token is in the path, so it goes only where the other machine issued it.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.mapError(() => failed("the download did not start")),
    );
    if (response.status !== 200) return yield* failed(`HTTP ${response.status}`);
    const hash = NodeCrypto.createHash("sha256");
    let received = 0;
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
    if (received !== offered.sizeBytes) return yield* failed("not the size it was offered at");
    if (hash.digest("hex") !== offered.sha256) {
      return yield* failed("not the sha256 it was offered with");
    }
    return target;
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

      // The first project here for each repository, matched by identity like a handoff.
      const shells = yield* projects
        .listShells()
        .pipe(Effect.mapError(() => refused("This machine's projects could not be read.")));
      const local = new Map<
        string,
        { readonly projectId: ProjectId; readonly root: string; readonly remote: string }
      >();
      for (const shell of shells) {
        if (shell.archivedAt != null) continue;
        const identity = yield* repositoryIdentities.resolve(shell.workspaceRoot);
        if (identity === null || local.has(identity.canonicalKey)) continue;
        local.set(identity.canonicalKey, {
          projectId: shell.id,
          root: shell.workspaceRoot,
          remote: identity.locator.remoteName,
        });
      }
      const captured = yield* peer.call({
        environmentId: input.source,
        tool: CAPTURE_TOOL,
        arguments: { xwingEnvironment: input.xwingEnvironment, repositories: [...local.keys()] },
        limits: { runtimeMode: "approval-required", interactionMode: "default" },
        success: XwingEnvironmentCapture,
      });
      const sourceName = peerText(captured.name);
      const pullId = (yield* random.uuidV4().pipe(Effect.orDie)).replaceAll("-", "");
      const launchKey = `xwing-pull:${input.source}:${captured.xwingEnvironmentId}:${pullId}`;
      const title = `${sourceName} (from ${label})`;
      // Set by the first repository that gets a checkout, even if a later step fails for it.
      const created: { environment?: NonNullable<XwingEnvironmentPullResult["environment"]> } = {};

      const pullRepository = Effect.fn("XwingEnvironmentPull.pullRepository")(function* (
        repository: XwingEnvironmentCapturedRepository,
        workspace: NonNullable<XwingEnvironmentCapturedRepository["workspace"]>,
        project: { readonly projectId: ProjectId; readonly root: string; readonly remote: string },
      ) {
        const bundle = yield* download(resolved.url, workspace.download, label);
        const plan = yield* transfer.import({
          repositoryPath: project.root,
          remote: project.remote,
          threadId: `xwing-pull:${pullId}:${repository.name}`,
          bundlePath: bundle,
          workspace: { tip: workspace.tip, branch: workspace.branch, snapshot: workspace.snapshot },
          peerLabel: label,
          unnamedBranch: `${WORKTREE_BRANCH_PREFIX}/${sanitizeBranchFragment(sourceName).slice(0, 40)}-${pullId.slice(0, 8)}`,
        });
        const prepared = yield* lifecycle.prepareLaunch({
          projectId: project.projectId,
          launchKey,
          title,
          branch: plan.checkout.branch,
          baseRef: plan.commit,
          startFromOrigin: false,
          baseIsCommit: true,
        });
        const launched = yield* developmentEnvironments.resolveLaunchWorkspace({
          projectId: project.projectId,
          xwingEnvironmentId: prepared.xwingEnvironmentId,
        });
        created.environment ??= {
          xwingEnvironmentId: prepared.xwingEnvironmentId,
          ...(launched.developmentEnvironment.number === null
            ? {}
            : { number: launched.developmentEnvironment.number }),
          name: launched.developmentEnvironment.name,
        };
        const worktreePath = launched.workspaceStrategy.worktreePath;
        if (plan.restoreSnapshot === null) {
          const content = yield* transfer.inspectCheckout({
            worktreePath,
            commit: plan.commit,
            snapshot: null,
          });
          if (content !== "clean") {
            return yield* new WorkspaceTransfer.WorkspaceImportError({
              reason: "checkout-not-clean",
            });
          }
        } else {
          yield* transfer.restoreSnapshot({ worktreePath, snapshot: plan.restoreSnapshot });
        }
        return {
          name: repository.name,
          status: "pulled",
          projectId: project.projectId,
          branch: plan.checkout.branch,
          worktreePath,
          ...(plan.renamedFrom === null ? {} : { renamedFrom: plan.renamedFrom }),
          uncommittedEdits: plan.restoreSnapshot !== null,
        } satisfies XwingEnvironmentPullRepository;
      });

      const repositories: Array<XwingEnvironmentPullRepository> = [];
      for (const repository of captured.repositories) {
        const name = peerText(repository.name);
        const project =
          repository.canonicalKey === null ? undefined : local.get(repository.canonicalKey);
        if (repository.workspace === undefined || project === undefined) {
          repositories.push({
            name,
            status: repository.problem === undefined ? "skipped" : "failed",
            reason:
              repository.problem === undefined
                ? "No project on this machine matches this repository. Add it as a project here to pull it."
                : `${label} could not send it: ${peerText(repository.problem)}`,
          });
          continue;
        }
        const pulled = yield* Effect.scoped(
          pullRepository({ ...repository, name }, repository.workspace, project),
        ).pipe(Effect.result);
        if (pulled._tag === "Success") {
          repositories.push(pulled.success);
        } else {
          repositories.push({
            name,
            status: "failed",
            reason: messageOf(pulled.failure, "Its work could not be rebuilt here."),
          });
        }
      }
      return {
        source: {
          xwingEnvironmentId: captured.xwingEnvironmentId,
          ...(captured.number === undefined ? {} : { number: captured.number }),
          name: sourceName,
        },
        ...(created.environment === undefined ? {} : { environment: created.environment }),
        repositories,
      };
    },
  );

  return XwingEnvironmentPull.of({ pull, capture });
});

export const layer = Layer.effect(XwingEnvironmentPull, make);
