import { WEAVE_HOME_DIR_NAME } from "@weave/shared/weaveHome";
import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(weaveHome: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(weaveHome)) {
    return Option.none();
  }
  const trimmed = weaveHome.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly weaveHome: Option.Option<string>;
  /** From `defaultHomeDirName`; `.weave` when omitted. */
  readonly homeDirName?: string;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.weaveHome), () =>
    input.joinPath(input.homeDirectory, input.homeDirName ?? WEAVE_HOME_DIR_NAME),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly weaveHome: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.weaveHome));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
