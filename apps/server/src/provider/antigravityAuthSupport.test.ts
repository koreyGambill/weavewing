import * as Sink from "effect/Sink";
import * as Deferred from "effect/Deferred";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as AcpErrors from "effect-acp/errors";
import { symlinksSupported } from "@weave/shared/testing/symlinks";

import {
  antigravityProfileForRuntime,
  type AntigravityAuthConfig,
  type AntigravityProfile,
  buildAntigravityAcpSpawnInput,
  isAntigravitySignInRequiredError,
  parseAntigravityLoginUrl,
  prepareAntigravityProfile,
  resolveAntigravityProfiles,
  startAntigravityLogin,
} from "./antigravityAuthSupport.ts";

// The paste-code link `agy acp --login` 1.5.20 prints, with its secrets replaced.
const loginUrl =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test-client" +
  "&code_challenge=test-challenge&code_challenge_method=S256&prompt=consent" +
  "&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code" +
  "&scope=openid&state=test-opaque-state";
const loginPrompt =
  "Open this link in a browser to log in with Google:\n\n" +
  `  ${loginUrl}\n\n` +
  "Then paste the authorization code, or the full URL of the page you land on, and press Enter:\n";

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const signInRequiredMessage = "Sign in to Antigravity in Settings before you continue.";
const posixHost = HostProcess.Platform.defaultValue() !== "win32";
const personal = { homePath: "", authMethod: "oauth-personal" as const };
const resolveProfiles = (
  settings: { readonly homePath: string; readonly authMethod: AntigravityAuthConfig["authMethod"] },
  instanceId = "antigravity",
  stateDir = "/userdata",
) =>
  resolveAntigravityProfiles({
    stateDir,
    instanceId: ProviderInstanceId.make(instanceId),
    settings,
    userHome: "/home/dev",
  });

describe("Antigravity process environment", () => {
  const profile: AntigravityProfile = {
    platform: "linux",
    geminiHome: "/weave/userdata/providers/antigravity/profile",
    appDataDirectory: "/weave/userdata/providers/antigravity/profile/antigravity-acp",
    isPrivate: true,
    tempDirectory: "/weave/userdata/antigravity-tmp/profile",
  };
  const shared: AntigravityProfile = {
    platform: "linux",
    geminiHome: "/home/developer/.gemini",
    appDataDirectory: "/home/developer/.gemini/antigravity-cli",
    isPrivate: false,
    tempDirectory: "/weave/userdata/antigravity-tmp/profile",
  };

  it("isolates the profile and harness after merging overrides without changing the base environment", () => {
    const baseEnv = {
      HOME: "/home/developer",
      PATH: "/usr/bin",
      GEMINI_API_KEY: "do-not-use-api-billing",
      google_api_key: "case-insensitive-api-key",
      GOOGLE_CLOUD_PROJECT: "do-not-use-project",
      GOOGLE_CLOUD_LOCATION: "do-not-use-location",
      GOOGLE_APPLICATION_CREDENTIALS: "/credentials.json",
      GOOGLE_CLOUD_QUOTA_PROJECT: "do-not-use-quota-project",
      GOOGLE_GENAI_USE_VERTEXAI: "true",
      AGY_ACP_CCPA_PROJECT: "do-not-use-consumer-project",
      AGY_ACP_ENABLE_OAUTH: "1",
      GEMINI_HOME: "/shared-gemini-home",
      gemini_home: "/alias-shared-home",
      AGY_ACP_FORCE_FILE_STORAGE: "0",
      ANTIGRAVITY_HARNESS_PATH: "/wrong-version/harness",
      CUSTOM_SETTING: "keep-this",
    };
    const original = { ...baseEnv };
    const spawn = buildAntigravityAcpSpawnInput({
      installation: {
        executablePath: "/release/acp",
        harnessPath: "/release/harness",
        source: "path",
      },
      profile,
      cwd: "/project",
      baseEnv,
    });

    expect(baseEnv).toEqual(original);
    expect(spawn).toEqual({
      command: "/release/acp",
      args: ["--uid="],
      cwd: "/project",
      extendEnv: false,
      env: {
        HOME: "/home/developer",
        PATH: "/usr/bin",
        CUSTOM_SETTING: "keep-this",
        GEMINI_HOME: profile.geminiHome,
        AGY_ACP_FORCE_FILE_STORAGE: "1",
        ANTIGRAVITY_HARNESS_PATH: "/release/harness",
        TMPDIR: profile.tempDirectory,
      },
    });
  });

  it("runs the agy CLI as `agy acp` with a private profile's own app data directory", () => {
    const spawn = buildAntigravityAcpSpawnInput({
      installation: { executablePath: "/usr/bin/agy", harnessPath: null, source: "path" },
      profile,
      cwd: "/project",
      baseEnv: { PATH: "/usr/bin", ANTIGRAVITY_HARNESS_PATH: "/stale/harness" },
    });

    expect(spawn.command).toBe("/usr/bin/agy");
    expect(spawn.args).toEqual([
      "acp",
      "--gemini-dir",
      profile.geminiHome,
      "--app-data-dir",
      "antigravity-acp",
    ]);
    expect(spawn.env).not.toHaveProperty("ANTIGRAVITY_HARNESS_PATH");
    expect(spawn.env).toMatchObject({ GEMINI_HOME: profile.geminiHome, PATH: "/usr/bin" });
  });

  it("stops only the managed agy CLI from replacing its own executable", () => {
    const spawnFor = (source: "override" | "managed" | "path") =>
      buildAntigravityAcpSpawnInput({
        installation: { executablePath: "/managed/antigravity", harnessPath: null, source },
        profile,
        cwd: "/project",
        baseEnv: { PATH: "/usr/bin" },
      });

    expect(spawnFor("managed").env).toMatchObject({ AGY_CLI_DISABLE_AUTO_UPDATE: "1" });
    expect(spawnFor("path").env).not.toHaveProperty("AGY_CLI_DISABLE_AUTO_UPDATE");
    expect(spawnFor("override").env).not.toHaveProperty("AGY_CLI_DISABLE_AUTO_UPDATE");
  });

  it("shares the CLI sign-in with the CLI's own app data and storage, still without ambient credentials", () => {
    const spawn = buildAntigravityAcpSpawnInput({
      installation: { executablePath: "/usr/bin/agy", harnessPath: null, source: "path" },
      profile: shared,
      cwd: "/project",
      baseEnv: {
        PATH: "/usr/bin",
        GEMINI_API_KEY: "ambient",
        GOOGLE_APPLICATION_CREDENTIALS: "/ambient.json",
        AGY_ACP_FORCE_FILE_STORAGE: "1",
      },
    });

    expect(spawn.args).toEqual(["acp", "--gemini-dir", shared.geminiHome]);
    expect(spawn.env).toEqual({
      PATH: "/usr/bin",
      GEMINI_HOME: shared.geminiHome,
      TMPDIR: shared.tempDirectory,
    });
  });

  it("runs the CLI's paste-code sign-in against the same profile as its sessions", () => {
    for (const target of [shared, profile]) {
      const session = buildAntigravityAcpSpawnInput({
        installation: { executablePath: "/usr/bin/agy", harnessPath: null, source: "path" },
        profile: target,
        cwd: "/project",
      });
      const login = buildAntigravityAcpSpawnInput({
        installation: { executablePath: "/usr/bin/agy", harnessPath: null, source: "path" },
        profile: target,
        cwd: "/project",
        login: true,
      });
      expect(login.args).toEqual(["acp", "--login", ...session.args.slice(1)]);
      expect(login.env).toEqual(session.env);
    }
  });

  it("passes only the configured method's credential and keeps the GCP pair out of the environment", () => {
    const baseEnv = { PATH: "/usr/bin", GOOGLE_API_KEY: "ambient-key" };
    const spawnFor = (auth: AntigravityAuthConfig) =>
      buildAntigravityAcpSpawnInput({
        installation: {
          executablePath: "/release/acp",
          harnessPath: "/release/harness",
          source: "path",
        },
        profile,
        cwd: "/project",
        baseEnv,
        auth,
      }).env ?? {};

    const geminiKey = spawnFor({
      authMethod: "gemini-api-key",
      apiKey: "gemini-secret",
      gcpProject: "proj",
      gcpLocation: "us-central1",
    });
    expect(geminiKey.GEMINI_API_KEY).toBe("gemini-secret");
    expect(geminiKey.GOOGLE_API_KEY).toBeUndefined();
    expect(geminiKey.GOOGLE_CLOUD_PROJECT).toBeUndefined();

    const vertexKey = spawnFor({
      authMethod: "agent-platform",
      apiKey: "vertex-secret",
      gcpProject: "",
      gcpLocation: "",
    });
    expect(vertexKey.GOOGLE_API_KEY).toBe("vertex-secret");
    expect(vertexKey.GEMINI_API_KEY).toBeUndefined();

    const business = spawnFor({
      authMethod: "oauth-business",
      apiKey: "ignored",
      gcpProject: "proj",
      gcpLocation: "us-central1",
    });
    expect(business.GEMINI_API_KEY).toBeUndefined();
    expect(business.GOOGLE_API_KEY).toBeUndefined();
  });

  it("isolates TEMP and TMP to the runtime directory on Windows", () => {
    const windowsProfile: AntigravityProfile = {
      platform: "win32",
      geminiHome: "C:\\state\\providers\\antigravity\\profile",
      appDataDirectory: "C:\\state\\providers\\antigravity\\profile\\antigravity-acp",
      isPrivate: true,
      tempDirectory: "C:\\state\\antigravity-tmp\\profile",
    };
    const input = {
      installation: {
        executablePath: "C:\\release\\agy_acp_server.exe",
        harnessPath: "C:\\release\\localharness_external.exe",
        source: "path" as const,
      },
      profile: windowsProfile,
      cwd: "C:\\project",
      baseEnv: { PATH: "C:\\Windows\\system32", TEMP: "C:\\Users\\user\\AppData\\Local\\Temp" },
    };
    const sharedTemp = buildAntigravityAcpSpawnInput(input);
    expect(sharedTemp.env?.TEMP).toBe(windowsProfile.tempDirectory);
    expect(sharedTemp.env?.TMP).toBe(windowsProfile.tempDirectory);
    const perRun = buildAntigravityAcpSpawnInput({
      ...input,
      runtimeTempDirectory: `${windowsProfile.tempDirectory}\\run-1`,
    });
    expect(perRun.env?.TEMP).toBe(`${windowsProfile.tempDirectory}\\run-1`);
    expect(perRun.env?.TMP).toBe(`${windowsProfile.tempDirectory}\\run-1`);
  });
  it.effect("keeps accounts separate even when instance IDs differ only by case", () =>
    Effect.gen(function* () {
      const first = yield* resolveProfiles(personal, "antigravity");
      const second = yield* resolveProfiles(personal, "Antigravity");
      expect(first.legacyProfile).toBe(
        "/userdata/providers/antigravity/ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32",
      );
      expect(first.legacyProfile.toLowerCase()).not.toBe(second.legacyProfile.toLowerCase());
      expect(first.runtimeTemp.toLowerCase()).not.toBe(second.runtimeTemp.toLowerCase());
    }).pipe(Effect.provide(Layer.mergeAll(NodeCrypto.layer, NodePath.layerPosix))),
  );

  it.effect("keeps the unpacked Windows runtime under MAX_PATH for long user names", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      // Deepest member of the official agy_acp_server_1.1.1 windows-x86_64 bundle.
      const deepestMember =
        "google3\\cloud\\developer_experience\\antigravity_extensions\\acp_server\\_private__agy_acp_server_bin.lazy_imports_info.json";
      const profiles = yield* resolveProfiles(
        personal,
        "antigravity",
        "C:\\Users\\a-twenty-char-person\\.weave\\userdata",
      );
      const extracted = (tempDirectory: string) =>
        path.join(tempDirectory, "run-AbC123", "_MEI000012ab2", deepestMember);
      // MAX_PATH is 260 including the terminating NUL.
      expect(extracted(profiles.runtimeTemp).length).toBeLessThan(260);
      expect(
        extracted(path.join(profiles.legacyProfile, "antigravity-acp", "tmp")).length,
      ).toBeGreaterThanOrEqual(260);
    }).pipe(Effect.provide(Layer.mergeAll(NodeCrypto.layer, NodePath.layerWin32))),
  );
});

it.layer(Layer.mergeAll(NodeCrypto.layer, NodePath.layerPosix))("Antigravity profiles", (it) => {
  it.effect("shares the CLI's ~/.gemini only for a Google account on the agy CLI", () =>
    Effect.gen(function* () {
      const profiles = yield* resolveProfiles({ homePath: " ", authMethod: "oauth-personal" });
      const legacy = `${profiles.legacyProfile}/antigravity-acp`;
      expect(antigravityProfileForRuntime(profiles, { harnessPath: null })).toEqual({
        geminiHome: "/home/dev/.gemini",
        appDataDirectory: "/home/dev/.gemini/antigravity-cli",
        isPrivate: false,
      });
      // The 1.4.5 harness has no CLI sign-in to share, so it keeps its own profile.
      expect(antigravityProfileForRuntime(profiles, { harnessPath: "/release/harness" })).toEqual({
        geminiHome: profiles.legacyProfile,
        appDataDirectory: legacy,
        isPrivate: true,
      });
      expect(profiles.sessionDirectories).toEqual(["/home/dev/.gemini/antigravity-cli", legacy]);
      expect(profiles.geminiHomes).toEqual(["/home/dev/.gemini", profiles.legacyProfile]);
    }),
  );

  it.effect("keeps every other sign-in method on the instance's own profile", () =>
    Effect.gen(function* () {
      for (const authMethod of ["gemini-api-key", "agent-platform", "oauth-business"] as const) {
        const profiles = yield* resolveProfiles({ homePath: "", authMethod });
        for (const harnessPath of [null, "/release/harness"]) {
          const location = antigravityProfileForRuntime(profiles, { harnessPath });
          expect(location.geminiHome).toBe(profiles.legacyProfile);
          expect(location.isPrivate).toBe(true);
        }
        expect(profiles.sessionDirectories.join()).not.toContain("/home/dev/.gemini");
      }
    }),
  );

  it.effect("uses an explicit profile path for every runtime and still finds legacy sessions", () =>
    Effect.gen(function* () {
      const profiles = yield* resolveProfiles({
        homePath: "~/agy-work",
        authMethod: "gemini-api-key",
      });
      const explicit = {
        geminiHome: "/home/dev/agy-work",
        appDataDirectory: "/home/dev/agy-work/antigravity-acp",
        isPrivate: true,
      };
      expect(profiles.cli).toEqual(explicit);
      expect(profiles.harness).toEqual(explicit);
      expect(profiles.sessionDirectories).toEqual([
        explicit.appDataDirectory,
        `${profiles.legacyProfile}/antigravity-acp`,
      ]);
    }),
  );

  it.effect("gives shared Google-account instances one credential store and others their own", () =>
    Effect.gen(function* () {
      const first = yield* resolveProfiles(personal, "antigravity");
      const second = yield* resolveProfiles(personal, "antigravity-work");
      const keyed = yield* resolveProfiles(
        { homePath: "", authMethod: "gemini-api-key" },
        "antigravity-key",
      );
      expect(first.cli.appDataDirectory).toBe(second.cli.appDataDirectory);
      expect(keyed.cli.appDataDirectory).not.toBe(first.cli.appDataDirectory);
    }),
  );
});

describe("Antigravity sign-in errors", () => {
  it("recognizes native auth-required errors", () => {
    expect(isAntigravitySignInRequiredError(AcpErrors.AcpRequestError.authRequired())).toBe(true);
  });

  it("does not treat other failures or arbitrary text as missing authentication", () => {
    const otherErrors = [
      new AcpErrors.AcpTransportError({ detail: "The process stopped.", cause: undefined }),
      new AcpErrors.AcpTransportError({
        detail: signInRequiredMessage,
        cause: undefined,
      }),
      AcpErrors.AcpRequestError.internalError(signInRequiredMessage),
      new Error(signInRequiredMessage),
      { detail: signInRequiredMessage },
      signInRequiredMessage,
      undefined,
    ];
    for (const error of otherErrors) expect(isAntigravitySignInRequiredError(error)).toBe(false);
  });
});

it.layer(NodeServices.layer)("Antigravity profile preparation", (it) => {
  const privateLocation = (path: Path.Path, geminiHome: string) => ({
    geminiHome,
    appDataDirectory: path.join(geminiHome, "antigravity-acp"),
    isPrivate: true,
  });

  const prepareSpawn = Effect.fn(function* (
    bundles: ReadonlyArray<string>,
    baseEnv: NodeJS.ProcessEnv = {},
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const profile = yield* prepareAntigravityProfile({
      location: privateLocation(path, path.join(directory, "profile")),
      tempDirectory: path.join(directory, "tmp"),
      userHome: path.join(directory, "home"),
      platform: "linux",
      baseEnv,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        exists: (candidate) => Effect.succeed(bundles.includes(candidate)),
      }),
    );
    return buildAntigravityAcpSpawnInput({
      installation: {
        executablePath: "/release/acp",
        harnessPath: "/release/harness",
        source: "path",
      },
      profile,
      cwd: directory,
      baseEnv,
    }).env;
  });

  it.effect(
    "launches Linux agents with the first available CA bundle, preferring absolute Nix paths",
    () =>
      Effect.gen(function* () {
        const systemBundles = ["/etc/pki/tls/certs/ca-bundle.crt", "/etc/ssl/cert.pem"];
        const nixBundle = "/nix/store/nss-cacert/etc/ssl/certs/ca-bundle.crt";
        expect((yield* prepareSpawn(systemBundles))?.SSL_CERT_FILE).toBe(systemBundles[0]);
        expect(
          (yield* prepareSpawn([nixBundle, ...systemBundles], { NIX_SSL_CERT_FILE: nixBundle }))
            ?.SSL_CERT_FILE,
        ).toBe(nixBundle);
        expect(
          (yield* prepareSpawn(systemBundles, { NIX_SSL_CERT_FILE: nixBundle }))?.SSL_CERT_FILE,
        ).toBe(systemBundles[0]);
        expect(
          (yield* prepareSpawn(["certs/local.pem", ...systemBundles], {
            NIX_SSL_CERT_FILE: "certs/local.pem",
          }))?.SSL_CERT_FILE,
        ).toBe(systemBundles[0]);
        expect((yield* prepareSpawn([]))?.SSL_CERT_FILE).toBeUndefined();
      }),
  );

  it.effect("preserves explicit certificate files and directories in Linux launches", () =>
    Effect.gen(function* () {
      const bundles = ["/etc/ssl/certs/ca-certificates.crt"];
      expect(
        (yield* prepareSpawn(bundles, { SSL_CERT_FILE: "/custom/ca.pem" }))?.SSL_CERT_FILE,
      ).toBe("/custom/ca.pem");
      const directoryEnv = yield* prepareSpawn(bundles, { SSL_CERT_DIR: "/custom/certs" });
      expect(directoryEnv?.SSL_CERT_DIR).toBe("/custom/certs");
      expect(directoryEnv?.SSL_CERT_FILE).toBeUndefined();
    }),
  );

  it.effect("creates a private profile's directories as owner-only and keeps its token", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
      const input = {
        location: privateLocation(path, path.join(temporaryDirectory, "profile")),
        tempDirectory: path.join(temporaryDirectory, "tmp"),
        userHome: path.join(temporaryDirectory, "home"),
      };
      const profile = yield* prepareAntigravityProfile(input);

      expect(profile.geminiHome).toBe(path.join(temporaryDirectory, "profile"));
      expect(yield* fs.exists(profile.appDataDirectory)).toBe(true);
      if ((yield* HostProcess.Platform) !== "win32") {
        expect((yield* fs.stat(profile.geminiHome)).mode & 0o777).toBe(0o700);
        expect((yield* fs.stat(profile.appDataDirectory)).mode & 0o777).toBe(0o700);
        expect((yield* fs.stat(profile.tempDirectory)).mode & 0o777).toBe(0o700);
      }

      const tokenPath = path.join(profile.appDataDirectory, "antigravity-oauth-token");
      yield* fs.writeFileString(tokenPath, "synthetic-token-fixture");
      yield* prepareAntigravityProfile(input);
      expect(yield* fs.readFileString(tokenPath)).toBe("synthetic-token-fixture");
    }),
  );

  it.effect("writes nothing into the shared ~/.gemini and changes none of its permissions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
      const userHome = path.join(temporaryDirectory, "home");
      const geminiHome = path.join(userHome, ".gemini");
      const location = {
        geminiHome,
        appDataDirectory: path.join(geminiHome, "antigravity-cli"),
        isPrivate: false,
      };
      const cliSettings = path.join(location.appDataDirectory, "settings.json");
      yield* fs.makeDirectory(path.join(location.geminiHome, "config", "skills", "review"), {
        recursive: true,
      });
      yield* fs.makeDirectory(location.appDataDirectory, { recursive: true });
      yield* fs.writeFileString(cliSettings, '{"model":"cli-choice"}\n');
      yield* fs.chmod(location.geminiHome, 0o755);
      const listing = Effect.gen(function* () {
        const entries = yield* fs.readDirectory(location.geminiHome, { recursive: true });
        return entries.toSorted();
      });
      const before = yield* listing;
      const modeBefore = (yield* fs.stat(location.geminiHome)).mode;

      const profile = yield* prepareAntigravityProfile({
        location,
        tempDirectory: path.join(temporaryDirectory, "tmp"),
        userHome,
        auth: {
          authMethod: "agent-platform",
          apiKey: "must-not-be-written",
          gcpProject: "proj",
          gcpLocation: "us-central1",
        },
      });

      expect(profile.isPrivate).toBe(false);
      expect(yield* listing).toEqual(before);
      expect((yield* fs.stat(location.geminiHome)).mode).toBe(modeBefore);
      expect(yield* fs.readFileString(cliSettings)).toBe('{"model":"cli-choice"}\n');
      expect(yield* fs.exists(profile.tempDirectory)).toBe(true);
    }),
  );

  it.effect.skipIf(!symlinksSupported)(
    "links only the user's existing global skill directories without touching real content",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
        const userHome = path.join(temporaryDirectory, "home");
        const profileDirectory = path.join(temporaryDirectory, "profile");
        const input = {
          location: privateLocation(path, profileDirectory),
          tempDirectory: path.join(temporaryDirectory, "tmp"),
          userHome,
        };
        const configSkills = path.join(userHome, ".gemini", "config", "skills");
        const cliSkills = path.join(userHome, ".gemini", "antigravity-cli", "skills");
        const isLink = (link: string) =>
          fs.readLink(link).pipe(
            Effect.as(true),
            Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
          );
        yield* fs.makeDirectory(path.join(configSkills, "review"), { recursive: true });

        yield* prepareAntigravityProfile(input);
        const configLink = path.join(profileDirectory, "config", "skills");
        const cliLink = path.join(profileDirectory, "antigravity-cli", "skills");
        expect(yield* fs.readLink(configLink)).toBe(configSkills);
        expect(yield* isLink(cliLink)).toBe(false);
        expect(yield* fs.exists(path.join(configLink, "review"))).toBe(true);
        expect(yield* fs.exists(path.join(profileDirectory, "config", "mcp_config.json"))).toBe(
          false,
        );

        // The harness leaves an empty folder where the link was skipped.
        yield* fs.makeDirectory(cliLink, { recursive: true });
        yield* prepareAntigravityProfile(input);
        expect((yield* fs.stat(cliLink)).type).toBe("Directory");

        yield* fs.makeDirectory(cliSkills, { recursive: true });
        yield* fs.remove(configLink);
        yield* fs.makeDirectory(path.join(configLink, "own-skill"), { recursive: true });
        yield* prepareAntigravityProfile(input);
        expect(yield* fs.readLink(cliLink)).toBe(cliSkills);
        expect(yield* fs.exists(path.join(configLink, "own-skill"))).toBe(true);
        expect((yield* fs.stat(configLink)).type).toBe("Directory");

        yield* fs.remove(cliLink);
        yield* fs.symlink(path.join(temporaryDirectory, "elsewhere"), cliLink);
        yield* prepareAntigravityProfile(input);
        expect(yield* fs.readLink(cliLink)).toBe(cliSkills);

        yield* fs.remove(cliSkills, { recursive: true });
        yield* prepareAntigravityProfile(input);
        expect(yield* isLink(cliLink)).toBe(false);
      }),
  );

  it.effect("rewrites the GCP block on every launch and never stores the API key", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temporaryDirectory = yield* fs.makeTempDirectoryScoped();
      const location = privateLocation(path, path.join(temporaryDirectory, "profile"));
      const tempDirectory = path.join(temporaryDirectory, "tmp");
      const profile = yield* prepareAntigravityProfile({
        location,
        tempDirectory,
        auth: {
          authMethod: "agent-platform",
          apiKey: "vertex-secret",
          gcpProject: "proj",
          gcpLocation: "us-central1",
        },
      });
      const settingsPath = path.join(profile.appDataDirectory, "settings.json");
      const first = yield* fs.readFileString(settingsPath);
      expect(decodeJson(first)).toEqual({
        auth: { type: "agent-platform" },
        gcp: { project: "proj", location: "us-central1" },
      });
      expect(first).not.toContain("vertex-secret");

      yield* prepareAntigravityProfile({ location, tempDirectory });
      expect(decodeJson(yield* fs.readFileString(settingsPath))).toEqual({
        auth: { type: "oauth-personal" },
      });
    }),
  );
});

describe("Antigravity paste-code sign-in", () => {
  it("accepts the Google link the CLI prints and nothing else", () => {
    expect(parseAntigravityLoginUrl(`  ${loginUrl}  `)).toBe(loginUrl);
    expect(
      parseAntigravityLoginUrl(loginUrl.replace("/o/oauth2/auth", "/o/oauth2/v2/auth")),
    ).toBeDefined();
    for (const line of [
      "Open this link in a browser to log in with Google:",
      loginUrl.replace("accounts.google.com", "accounts.google.com.example.test"),
      loginUrl.replace("https://", "http://"),
      loginUrl.replace("response_type=code", "response_type=token"),
      `${loginUrl}#fragment`,
      `${loginUrl}&state=second-state`,
      loginUrl.replace("/o/oauth2/auth", "/signin"),
      `https://user:pass@accounts.google.com/o/oauth2/auth?${loginUrl.split("?")[1]}`,
    ]) {
      expect(parseAntigravityLoginUrl(line)).toBeUndefined();
    }
  });

  const instanceId = ProviderInstanceId.make("antigravity-login-test");
  const fakeLogin = (output: (code: string) => string, outcome: { readonly exitCode: number }) =>
    Effect.gen(function* () {
      const codeReceived = yield* Deferred.make<string>();
      const written: Array<string> = [];
      const spawned: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.sync(() => {
          if (command._tag === "StandardCommand") spawned.push(command.args.map(String));
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Deferred.await(codeReceived).pipe(
              Effect.as(ChildProcessSpawner.ExitCode(outcome.exitCode)),
            ),
            isRunning: Effect.succeed(true),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.forEach((chunk: Uint8Array) =>
              Effect.gen(function* () {
                written.push(new TextDecoder().decode(chunk));
                yield* Deferred.succeed(codeReceived, written.join(""));
              }),
            ),
            stdout: Stream.encodeText(Stream.make(loginPrompt)).pipe(
              Stream.concat(
                Stream.fromEffect(Deferred.await(codeReceived)).pipe(
                  Stream.flatMap((code) => Stream.encodeText(Stream.make(output(code.trim())))),
                ),
              ),
            ),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }),
      );
      const login = yield* startAntigravityLogin({
        instanceId,
        spawn: {
          command: "/usr/bin/agy",
          args: ["acp", "--login", "--gemini-dir", "/home/dev/.gemini"],
          env: {},
          extendEnv: false,
        },
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
      return { login, written, spawned, codeReceived };
    });

  it.effect("shows the printed link and writes the pasted code to the CLI's stdin", () =>
    Effect.gen(function* () {
      const harness = yield* fakeLogin(() => "", { exitCode: 0 });
      expect(yield* harness.login.authorizationUrl).toBe(loginUrl);
      yield* harness.login.submit("4/0Ab-pasted-code");
      expect(yield* Deferred.await(harness.codeReceived)).toBe("4/0Ab-pasted-code\n");
      yield* harness.login.result;
      expect(harness.spawned).toEqual([["acp", "--login", "--gemini-dir", "/home/dev/.gemini"]]);
    }).pipe(Effect.scoped),
  );

  it.effect("surfaces a rejected code and logs only its class, never CLI output", () =>
    Effect.gen(function* () {
      const warnings: Array<unknown> = [];
      const logger = Logger.make(({ message, logLevel }) => {
        if (logLevel === "Warn") warnings.push(message);
      });
      const result = yield* Effect.gen(function* () {
        // The CLI's error line can echo what was pasted, so none of its output may be logged.
        const harness = yield* fakeLogin(
          (code) => `\ncouldn't log in: oauth2: "invalid_grant" for code ${code}\n`,
          { exitCode: 1 },
        );
        yield* harness.login.authorizationUrl;
        yield* harness.login.submit("bad-pasted-code");
        return yield* harness.login.result.pipe(Effect.result);
      }).pipe(Effect.scoped, Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));

      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure.detail).toBe(
          "Google did not accept that code. Start sign-in again and paste the new code.",
        );
      }
      const logged = JSON.stringify(warnings);
      expect(logged).toContain("code rejected");
      expect(logged).not.toContain("invalid_grant");
      expect(logged).not.toContain("bad-pasted-code");
      expect(logged).not.toContain("test-opaque-state");
    }),
  );

  it.effect("fails and logs when the CLI exits without printing a link", () =>
    Effect.gen(function* () {
      const warnings: Array<unknown> = [];
      const logger = Logger.make(({ message, logLevel }) => {
        if (logLevel === "Warn") warnings.push(message);
      });
      const spawner = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(2)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.encodeText(Stream.make("Error: unknown flag: --login\n")),
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        ),
      );
      const url = yield* Effect.gen(function* () {
        const login = yield* startAntigravityLogin({
          instanceId,
          spawn: { command: "/usr/bin/agy", args: ["acp", "--login"], env: {} },
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
        return yield* login.authorizationUrl.pipe(Effect.result);
      }).pipe(Effect.scoped, Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));

      expect(Result.isFailure(url)).toBe(true);
      if (Result.isFailure(url)) {
        expect(url.failure.detail).toBe("Antigravity did not show a Google sign-in link.");
      }
      const logged = JSON.stringify(warnings);
      expect(logged).toContain("no link");
      expect(logged).not.toContain("unknown flag");
    }),
  );
});

describe("Antigravity paste-code sign-in process", () => {
  const instanceId = ProviderInstanceId.make("antigravity-login-process-test");
  const runScript = (script: string) =>
    startAntigravityLogin({
      instanceId,
      spawn: { command: "/bin/sh", args: ["-c", script], env: {}, extendEnv: false },
    });

  it.live.skipIf(!posixHost)("fails the link waiter as soon as the CLI dies by signal", () =>
    Effect.gen(function* () {
      const url = yield* runScript("kill -KILL $$").pipe(
        Effect.flatMap((login) => login.authorizationUrl),
        Effect.result,
        Effect.scoped,
        Effect.timeout("10 seconds"),
      );
      expect(Result.isFailure(url)).toBe(true);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live.skipIf(!posixHost)("kills a login that ignores SIGTERM when sign-in stops", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const pidFile = path.join(directory, "pid");
      yield* Effect.gen(function* () {
        const login = yield* runScript(
          `trap '' TERM; echo $$ > '${pidFile}'; printf '%s\\n' '${loginUrl}'; while :; do sleep 1; done`,
        );
        expect(yield* login.authorizationUrl).toBe(loginUrl);
      }).pipe(Effect.scoped, Effect.timeout("15 seconds"));
      const pid = (yield* fs.readFileString(pidFile)).trim();
      expect(yield* fs.exists(`/proc/${pid}`)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
