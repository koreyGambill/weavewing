// @effect-diagnostics nodeBuiltinImport:off - Build bootstrap reads optional root env files before an Effect runtime exists.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { UNBAKED_TELEMETRY_ENV_KEYS } from "@weave/shared/weavewingOutbound";

/**
 * The mobile app's display name and native identifier (iOS bundle ID and Android package) for each
 * build variant. `apps/mobile/app.config.ts` and the scripts that drive native builds share it.
 */
export const MOBILE_APP_VARIANTS = {
  development: { name: "Weavewing Dev", identifier: "dev.wingstack.weavewing.mobile.dev" },
  preview: { name: "Weavewing Preview", identifier: "dev.wingstack.weavewing.mobile.preview" },
  production: { name: "Weavewing", identifier: "dev.wingstack.weavewing.mobile" },
} as const;

/**
 * The Xcode workspace, scheme and product name `expo prebuild` derives from an app name, such as
 * `WeavewingDev` for `Weavewing Dev`.
 */
export function mobileIosProjectName(appName: string): string {
  return appName.replace(/[^A-Za-z0-9]/g, "");
}

type Environment = Readonly<Record<string, string | undefined>>;

const REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(import.meta.url), "../../..");

/** The root `.env` and `.env.local` under the process env, without exporters a build never bakes in. */
export function loadRepoEnv({
  baseEnv = process.env,
  repoRoot = REPO_ROOT,
}: {
  readonly baseEnv?: Environment;
  readonly repoRoot?: string;
} = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...readEnvFile(NodePath.join(repoRoot, ".env")),
    ...readEnvFile(NodePath.join(repoRoot, ".env.local")),
    ...baseEnv,
  };
  for (const key of UNBAKED_TELEMETRY_ENV_KEYS) delete env[key];
  return env;
}

function readEnvFile(path: string): Record<string, string | undefined> {
  return NodeFS.existsSync(path) ? NodeUtil.parseEnv(NodeFS.readFileSync(path, "utf8")) : {};
}
