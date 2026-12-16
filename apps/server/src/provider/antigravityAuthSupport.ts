// @effect-diagnostics-next-line nodeBuiltinImport:off - Effect's symlink has no type argument, and Windows needs a junction to link without elevation.
import * as NodeFSP from "node:fs/promises";

import {
  ProviderSetupError,
  type AntigravityAuthMethod,
  type AntigravitySettings,
  type ProviderInstanceId,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as AcpErrors from "effect-acp/errors";

import { expandHomePath } from "@weave/provider-core/server/pathExpansion";
import type * as AcpSessionRuntime from "@weave/provider-acp/server/AcpSessionRuntime";
import {
  antigravityUserSkillDirectories,
  resolveAntigravityUserHome,
} from "./Drivers/AntigravitySkills.ts";

const maxAuthorizationUrlLength = 16_384;
const ProfileSettingsFile = Schema.Struct({
  auth: Schema.Struct({ type: Schema.String }),
  gcp: Schema.optional(
    Schema.Struct({
      project: Schema.optional(Schema.String),
      location: Schema.optional(Schema.String),
    }),
  ),
});
const encodeProfileSettings = Schema.encodeSync(Schema.fromJsonString(ProfileSettingsFile));
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);

const removedEnvironmentKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "ANTIGRAVITY_HARNESS_PATH",
]);

/** Where an instance's agent keeps its sign-in, conversations and brain files. */
export interface AntigravityProfileLocation {
  /** Passed as `--gemini-dir` (or `GEMINI_HOME` to the 1.4.5 harness). */
  readonly geminiHome: string;
  readonly appDataDirectory: string;
  /**
   * A private profile keeps its own sign-in and Weavewing writes its settings. Otherwise the
   * instance shares the user's own `agy` sign-in in ~/.gemini and leaves it untouched.
   */
  readonly isPrivate: boolean;
}

function privateLocation(path: Path.Path, geminiHome: string): AntigravityProfileLocation {
  return {
    geminiHome,
    appDataDirectory: path.join(geminiHome, "antigravity-acp"),
    isPrivate: true,
  };
}

/** Every folder an Antigravity instance uses, so launches, sign-in and readers agree. */
export interface AntigravityProfiles {
  /** Where `agy` keeps the sign-in; Settings sign-in writes here. */
  readonly cli: AntigravityProfileLocation;
  /** The 1.4.5 harness cannot share the CLI sign-in, so it keeps a private profile. */
  readonly harness: AntigravityProfileLocation;
  /** The profile every instance used before instances could share the CLI sign-in. */
  readonly legacyProfile: string;
  /** Folders that can hold this instance's native sessions, checked in order. */
  readonly sessionDirectories: ReadonlyArray<string>;
  /** Profiles whose global hooks or MCP servers could run before a helper prompt. */
  readonly geminiHomes: ReadonlyArray<string>;
  /** Keep short: 120-character archive members under a longer name would exceed Windows' 260-character limit. */
  readonly runtimeTemp: string;
}

export function antigravityProfileForRuntime(
  profiles: AntigravityProfiles,
  runtime: { readonly harnessPath: string | null },
): AntigravityProfileLocation {
  return runtime.harnessPath === null ? profiles.cli : profiles.harness;
}

/**
 * A Google-account instance without a profile path shares ~/.gemini with the user's `agy`, as
 * Claude and Codex share theirs. Any other method keeps a private profile, so it never inherits
 * whichever account and billing ~/.gemini holds. Nothing deletes the legacy profile, and a
 * session missing from the current profile is looked up there.
 */
export const resolveAntigravityProfiles = Effect.fn("resolveAntigravityProfiles")(
  function* (input: {
    readonly stateDir: string;
    readonly instanceId: ProviderInstanceId;
    readonly settings: Pick<AntigravitySettings, "homePath" | "authMethod">;
    readonly userHome: string;
  }) {
    const path = yield* Path.Path;
    const directories = yield* resolveAntigravityInstanceDirectories(
      input.stateDir,
      input.instanceId,
    );
    const legacy = privateLocation(path, directories.profile);
    const homePath = input.settings.homePath.trim();
    const explicit =
      homePath.length === 0
        ? undefined
        : privateLocation(path, path.resolve(expandHomePath(homePath, input.userHome)));
    const sharedHome = path.join(input.userHome, ".gemini");
    const cli =
      explicit ??
      (input.settings.authMethod === "oauth-personal"
        ? {
            geminiHome: sharedHome,
            appDataDirectory: path.join(sharedHome, "antigravity-cli"),
            isPrivate: false,
          }
        : legacy);
    const harness = explicit ?? legacy;
    return {
      cli,
      harness,
      legacyProfile: directories.profile,
      sessionDirectories: [
        ...new Set([cli.appDataDirectory, harness.appDataDirectory, legacy.appDataDirectory]),
      ],
      geminiHomes: [...new Set([cli.geminiHome, harness.geminiHome])],
      runtimeTemp: directories.runtimeTemp,
    } satisfies AntigravityProfiles;
  },
);

export interface AntigravityProfile extends AntigravityProfileLocation {
  readonly platform: NodeJS.Platform;
  readonly tempDirectory: string;
  readonly caBundlePath?: string;
}

export interface AntigravityAuthConfig {
  readonly authMethod: AntigravityAuthMethod;
  readonly apiKey: string;
  readonly gcpProject: string;
  readonly gcpLocation: string;
}

const ANTIGRAVITY_PERSONAL_AUTH: AntigravityAuthConfig = {
  authMethod: "oauth-personal",
  apiKey: "",
  gcpProject: "",
  gcpLocation: "",
};

export function antigravityAuthUsesBrowser(authMethod: AntigravityAuthMethod): boolean {
  return authMethod === "oauth-personal" || authMethod === "oauth-business";
}

export function antigravityAuthLabel(authMethod: AntigravityAuthMethod): string {
  switch (authMethod) {
    case "oauth-personal":
      return "Google account";
    case "oauth-business":
      return "Gemini Enterprise";
    case "gemini-api-key":
      return "Gemini API key";
    case "agent-platform":
      return "Agent Platform";
  }
}

export function antigravityAuthConfigIssue(auth: AntigravityAuthConfig): string | null {
  switch (auth.authMethod) {
    case "oauth-personal":
      return null;
    case "oauth-business":
      return auth.gcpProject && auth.gcpLocation
        ? null
        : "Gemini Enterprise needs a GCP project and location in the Antigravity provider settings.";
    case "gemini-api-key":
      return auth.apiKey ? null : "Enter a Gemini API key in the Antigravity provider settings.";
    case "agent-platform":
      return auth.apiKey || (auth.gcpProject && auth.gcpLocation)
        ? null
        : "Agent Platform needs an API key, or a GCP project and location, in the Antigravity provider settings.";
  }
}

/**
 * `auth.type` names the selected method so a native logout clears only that method's credentials
 * instead of every stored token. Never holds a credential.
 */
function antigravityProfileSettings(auth: AntigravityAuthConfig): string {
  const gcp = {
    ...(auth.gcpProject ? { project: auth.gcpProject } : {}),
    ...(auth.gcpLocation ? { location: auth.gcpLocation } : {}),
  };
  return `${encodeProfileSettings({
    auth: { type: auth.authMethod },
    ...(Object.keys(gcp).length > 0 ? { gcp } : {}),
  })}\n`;
}

function authSupportError(detail: string) {
  return new AcpErrors.AcpTransportError({ detail, cause: undefined });
}

export function isAntigravitySignInRequiredError(error: unknown): boolean {
  return isAcpRequestError(error) && error.code === -32000;
}

/** Hashes the instance ID so case-only differences stay separate on case-insensitive filesystems. */
const resolveAntigravityInstanceDirectories = Effect.fn("resolveAntigravityInstanceDirectories")(
  function* (stateDir: string, instanceId: ProviderInstanceId) {
    const digest = yield* Digest.Digest;
    const path = yield* Path.Path;
    const key = Hex.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(instanceId)),
    );
    return {
      profile: path.join(stateDir, "providers", "antigravity", key),
      runtimeTemp: path.join(stateDir, "antigravity-tmp", key.slice(0, 12)),
    };
  },
);

function antigravityEnvironment(
  profile: AntigravityProfile,
  baseEnv: NodeJS.ProcessEnv,
  auth: AntigravityAuthConfig,
  runtimeTempDirectory?: string,
) {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    // Windows treats environment keys as case-insensitive. Remove aliases too.
    if (!removedEnvironmentKeys.has(key.toUpperCase())) environment[key] = value;
  }
  // Put the GCP pair in settings.json because GOOGLE_API_KEY takes precedence in the environment.
  const credential =
    auth.authMethod === "gemini-api-key" && auth.apiKey
      ? { GEMINI_API_KEY: auth.apiKey }
      : auth.authMethod === "agent-platform" && auth.apiKey
        ? { GOOGLE_API_KEY: auth.apiKey }
        : {};
  // Each launch unpacks about 1 GB; use Weave-owned temp so the driver can reclaim files after force-kill.
  const tempDirectory = runtimeTempDirectory ?? profile.tempDirectory;
  return {
    ...environment,
    ...credential,
    ...(profile.caBundlePath !== undefined &&
    baseEnv.SSL_CERT_FILE === undefined &&
    baseEnv.SSL_CERT_DIR === undefined
      ? { SSL_CERT_FILE: profile.caBundlePath }
      : {}),
    GEMINI_HOME: profile.geminiHome,
    // A private profile keeps its token beside its settings. The shared CLI sign-in uses the CLI's
    // own storage, which on macOS can be the Keychain.
    ...(profile.isPrivate ? { AGY_ACP_FORCE_FILE_STORAGE: "1" } : {}),
    ...(profile.platform === "win32"
      ? { TEMP: tempDirectory, TMP: tempDirectory }
      : { TMPDIR: tempDirectory }),
  };
}

class AntigravitySkillLinkError extends Schema.TaggedError<AntigravitySkillLinkError>()(
  "AntigravitySkillLinkError",
  { link: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not link Antigravity user skills at ${this.link}.`;
  }
}

/** A private GEMINI_HOME isolates credentials/hooks/MCP; link global skills from the real ~/.gemini. */
const linkAntigravityUserSkills = Effect.fn("linkAntigravityUserSkills")(function* (input: {
  readonly profileDirectory: string;
  readonly userHome: string;
  readonly platform: NodeJS.Platform;
}): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const links = antigravityUserSkillDirectories(path, input.profileDirectory);
  const targets = antigravityUserSkillDirectories(path, path.join(input.userHome, ".gemini"));
  for (const [link, target] of [
    [links[0], targets[0]],
    [links[1], targets[1]],
  ] as const) {
    if (link === target) continue;
    yield* Effect.gen(function* () {
      // The harness creates these folders itself, and mkdir fails on a dangling link.
      if (!(yield* fs.exists(target))) {
        const linked = yield* fs.readLink(link).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (linked) yield* fs.remove(link);
        return;
      }
      const existing = yield* fs.readLink(link).pipe(
        Effect.map((value): string | undefined => path.resolve(path.dirname(link), value)),
        Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
        // An empty folder is the harness's placeholder from a launch without the link.
        // rmdir refuses a non-empty folder, so content added meanwhile is never deleted.
        Effect.catch((error) =>
          Effect.tryPromise({
            try: () => NodeFSP.rmdir(link),
            catch: (cause) => new AntigravitySkillLinkError({ link, cause }),
          }).pipe(
            Effect.as(undefined),
            Effect.mapError(() => error),
          ),
        ),
      );
      if (existing === target) return;
      if (existing !== undefined) {
        yield* fs.remove(link);
      }
      yield* fs.makeDirectory(path.dirname(link), { recursive: true });
      yield* Effect.tryPromise({
        try: () => NodeFSP.symlink(target, link, input.platform === "win32" ? "junction" : "dir"),
        catch: (cause) => new AntigravitySkillLinkError({ link, cause }),
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Antigravity user skills are not linked into the profile.", {
          link,
          target,
          error,
        }),
      ),
    );
  }
});

/**
 * Prepares one launch. A private profile gets its directories, settings and skill links; the
 * shared ~/.gemini is never written, so the CLI's own settings and sign-in stay authoritative.
 */
export const prepareAntigravityProfile = Effect.fn("prepareAntigravityProfile")(function* (input: {
  readonly location: AntigravityProfileLocation;
  readonly tempDirectory: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly auth?: AntigravityAuthConfig;
  readonly userHome?: string;
}) {
  const auth = input.auth ?? ANTIGRAVITY_PERSONAL_AUTH;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = input.platform ?? (yield* HostProcess.Platform);
  let caBundlePath: string | undefined;
  if (platform === "linux") {
    // Bundled Python may look for certificates at paths absent on this distribution.
    // Relative paths would resolve differently when the agent runs in the project directory.
    for (const candidate of [
      (input.baseEnv ?? process.env).NIX_SSL_CERT_FILE,
      "/etc/ssl/certs/ca-bundle.crt",
      "/etc/ssl/certs/ca-certificates.crt",
      "/etc/pki/tls/certs/ca-bundle.crt",
      "/etc/ssl/cert.pem",
    ]) {
      if (
        candidate &&
        path.isAbsolute(candidate) &&
        (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))
      ) {
        caBundlePath = candidate;
        break;
      }
    }
  }
  const profile: AntigravityProfile = {
    ...input.location,
    platform,
    tempDirectory: input.tempDirectory,
    ...(caBundlePath === undefined ? {} : { caBundlePath }),
  };
  const privateDirectories = profile.isPrivate
    ? [profile.geminiHome, profile.appDataDirectory]
    : [];
  for (const directory of [...privateDirectories, profile.tempDirectory]) {
    yield* fs
      .makeDirectory(directory, { recursive: true, mode: 0o700 })
      .pipe(
        Effect.mapError(() =>
          authSupportError("The Antigravity profile directory could not be created."),
        ),
      );
    if (platform !== "win32") {
      yield* fs
        .chmod(directory, 0o700)
        .pipe(
          Effect.mapError(() =>
            authSupportError("The Antigravity profile directory permissions could not be set."),
          ),
        );
    }
  }
  if (!profile.isPrivate) return profile;
  yield* fs
    .writeFileString(
      path.join(profile.appDataDirectory, "settings.json"),
      antigravityProfileSettings(auth),
    )
    .pipe(
      Effect.mapError(() =>
        authSupportError("The Antigravity profile settings could not be written."),
      ),
    );
  const userHome =
    input.userHome ??
    resolveAntigravityUserHome(
      platform,
      input.baseEnv ?? process.env,
      yield* HostProcess.HomeDirectory,
    );
  yield* linkAntigravityUserSkills({ profileDirectory: profile.geminiHome, userHome, platform });
  return profile;
});

/**
 * The agy CLI replaces its own executable when it updates, which breaks the managed install's
 * recorded size and leaves Weavewing reporting it incomplete. Weavewing updates that copy itself.
 */
export function antigravityUpdateEnvironment(source: "override" | "managed" | "path") {
  return source === "managed" ? { AGY_CLI_DISABLE_AUTO_UPDATE: "1" } : {};
}

export function buildAntigravityAcpSpawnInput(input: {
  readonly installation: {
    readonly executablePath: string;
    readonly harnessPath: string | null;
    readonly source: "override" | "managed" | "path";
  };
  readonly profile: AntigravityProfile;
  readonly cwd: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly auth?: AntigravityAuthConfig;
  readonly runtimeTempDirectory?: string;
  /** Runs the CLI's paste-code sign-in instead of the ACP server. */
  readonly login?: boolean;
}): AcpSessionRuntime.AcpSpawnInput {
  return {
    command: input.installation.executablePath,
    // The agy CLI has no harness sibling and serves ACP through its `acp` subcommand.
    args:
      input.installation.harnessPath === null
        ? [
            "acp",
            ...(input.login === true ? ["--login"] : []),
            "--gemini-dir",
            input.profile.geminiHome,
            // The CLI joins this beneath gemini-dir, including when the value is absolute.
            ...(input.profile.isPrivate ? ["--app-data-dir", "antigravity-acp"] : []),
          ]
        : input.profile.platform === "linux"
          ? ["--uid="]
          : [],
    cwd: input.cwd,
    env: {
      ...antigravityEnvironment(
        input.profile,
        input.baseEnv ?? process.env,
        input.auth ?? ANTIGRAVITY_PERSONAL_AUTH,
        input.runtimeTempDirectory,
      ),
      ...antigravityUpdateEnvironment(input.installation.source),
      ...(input.installation.harnessPath === null
        ? {}
        : { ANTIGRAVITY_HARNESS_PATH: input.installation.harnessPath }),
    },
    extendEnv: false,
  };
}

/**
 * Returns the Google link that `agy acp --login` prints, or undefined for any other line. The link
 * redirects to a page that shows a code to paste, so no local listener is involved.
 */
export function parseAntigravityLoginUrl(line: string): string | undefined {
  const candidate = line.trim();
  if (
    !candidate.startsWith("https://accounts.google.com/") ||
    candidate.length > maxAuthorizationUrlLength ||
    /\s/.test(candidate) ||
    !URL.canParse(candidate)
  ) {
    return undefined;
  }
  const url = new URL(candidate);
  return url.origin === "https://accounts.google.com" &&
    (url.pathname === "/o/oauth2/auth" || url.pathname === "/o/oauth2/v2/auth") &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    url.searchParams.get("response_type") === "code" &&
    url.searchParams.getAll("redirect_uri").length === 1 &&
    url.searchParams.getAll("state").length === 1
    ? candidate
    : undefined;
}

type LoginFailure = "code rejected" | "not approved" | "no link" | "exited" | "stopped";

const loginFailureMessages: Record<LoginFailure, string> = {
  "code rejected": "Google did not accept that code. Start sign-in again and paste the new code.",
  "not approved": "Google sign-in was not approved. Start sign-in again.",
  "no link": "Antigravity did not show a Google sign-in link.",
  exited: "Google sign-in failed. Start sign-in again.",
  stopped: "Antigravity sign-in stopped unexpectedly.",
};

/** A running `agy acp --login`, which prints a Google link and reads the resulting code from stdin. */
export interface AntigravityLogin {
  readonly authorizationUrl: Effect.Effect<string, ProviderSetupError>;
  readonly submit: (code: string) => Effect.Effect<void, ProviderSetupError>;
  /** Succeeds once the CLI stored the sign-in and exited. */
  readonly result: Effect.Effect<void, ProviderSetupError>;
}

export const startAntigravityLogin = Effect.fn("startAntigravityLogin")(function* (input: {
  readonly instanceId: ProviderInstanceId;
  readonly spawn: AcpSessionRuntime.AcpSpawnInput;
}): Effect.fn.Return<
  AntigravityLogin,
  ProviderSetupError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> {
  const failure = (failureClass: LoginFailure, cause?: unknown) =>
    new ProviderSetupError({
      instanceId: input.instanceId,
      operation: "start",
      detail: loginFailureMessages[failureClass],
      ...(cause === undefined ? {} : { cause }),
    });
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner
    .spawn(
      ChildProcess.make(input.spawn.command, input.spawn.args, {
        ...(input.spawn.cwd === undefined ? {} : { cwd: input.spawn.cwd }),
        ...(input.spawn.env === undefined ? {} : { env: input.spawn.env }),
        extendEnv: input.spawn.extendEnv ?? false,
        shell: false,
        stdin: "pipe",
        // Cancel and timeout close the scope; a login that ignores SIGTERM must not outlive them.
        forceKillAfter: "3 seconds",
      }),
    )
    .pipe(Effect.mapError((cause) => failure("stopped", cause)));
  const authorizationUrl = yield* Deferred.make<string, ProviderSetupError>();
  // Output stays in memory to classify a failure. It can echo the pasted code, so it is never logged.
  let rejectedCode = false;
  let notApproved = false;
  const lines = (stream: typeof child.stdout) =>
    stream.pipe(Stream.decodeText(), Stream.splitLines);
  const output = yield* Stream.merge(lines(child.stdout), lines(child.stderr)).pipe(
    Stream.runForEach((line) => {
      const url = parseAntigravityLoginUrl(line);
      if (url !== undefined) return Deferred.succeed(authorizationUrl, url).pipe(Effect.asVoid);
      if (/invalid_grant/i.test(line)) rejectedCode = true;
      if (/access_denied/i.test(line)) notApproved = true;
      return Effect.void;
    }),
    Effect.forkScoped,
  );
  const result = yield* Effect.gen(function* () {
    const exitCode = Number(yield* child.exitCode);
    yield* Fiber.join(output).pipe(Effect.timeout("2 seconds"), Effect.ignore);
    if (!(yield* Deferred.isDone(authorizationUrl)))
      return { exitCode, failure: "no link" } as const;
    if (exitCode === 0) return { exitCode, failure: undefined };
    return {
      exitCode,
      failure: rejectedCode ? "code rejected" : notApproved ? "not approved" : "exited",
    } as const;
  }).pipe(
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.succeed({ exitCode: undefined, failure: "stopped" as const, cause }),
    }),
    Effect.flatMap((outcome) =>
      Effect.gen(function* () {
        if (outcome.failure === undefined) return;
        yield* Effect.logWarning("Antigravity sign-in failed.", {
          exitCode: outcome.exitCode,
          failure: outcome.failure,
        });
        const error = failure(outcome.failure, "cause" in outcome ? outcome.cause : undefined);
        // Any exit, including one by signal, settles the link waiter instead of leaving it waiting.
        yield* Deferred.fail(authorizationUrl, error);
        return yield* error;
      }),
    ),
    Effect.forkScoped,
  );
  return {
    authorizationUrl: Deferred.await(authorizationUrl),
    submit: (code) =>
      Stream.run(Stream.encodeText(Stream.make(`${code}\n`)), child.stdin).pipe(
        Effect.mapError(
          () =>
            new ProviderSetupError({
              instanceId: input.instanceId,
              operation: "start",
              detail: "Could not send the code to Antigravity. Start sign-in again.",
            }),
        ),
      ),
    result: Fiber.join(result),
  };
});
