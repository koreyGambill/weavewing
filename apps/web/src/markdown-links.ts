import { isLocalEditorFileUrl } from "@weave/contracts";
import { renderCodexInlineDirectivesAsMarkdown } from "@weave/shared/codexMarkdownDirectives";
import { parseComposerContextHref } from "@weave/shared/composerContextReferences";
import { decodeMarkdownLinkEscapes } from "@weave/shared/markdownPipeline";
import { fileBasename, isAbsolutePath, workspaceRelativeFilePath } from "@weave/shared/path";
import {
  extractInlineCodeSpans,
  extractMarkdownLinkHrefs,
  inlineCodeFilePathCandidate,
  isRelativeFilePath,
  normalizeMarkdownLinkDestination,
  parseMarkdownFileLink,
  resolveMarkdownFileLinkTarget,
} from "@weave/shared/markdownLinks";
import {
  formatFilePathPosition,
  parseFileUrlHref,
  splitFilePathPosition,
} from "@weave/shared/fileLinks";

import { formatWorkspaceRelativePath } from "./filePathDisplay";
import { isTerminalLinkActivation } from "./terminal-links";

export interface MarkdownFileLinkMeta {
  filePath: string;
  workspaceLookupPath: string | null;
  targetPath: string;
  displayPath: string;
  workspaceRelativePath: string | null;
  basename: string;
  line?: number;
  column?: number;
  endLine?: number;
}

export function shouldOpenMarkdownFileLinkInEditor(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  platform?: string,
): boolean {
  return isTerminalLinkActivation(event, platform);
}

export function rewriteMarkdownFileUriHref(href: string | undefined): string | null {
  if (!href) return null;
  const target = parseFileUrlHref(normalizeMarkdownLinkDestination(href));
  return target ? `${target.path}${target.hash}` : null;
}

const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;

export function normalizeMarkdownLinkHrefKey(href: string): string {
  const normalizedHref = normalizeMarkdownLinkDestination(href);
  const rewrittenHref = rewriteMarkdownFileUriHref(normalizedHref) ?? normalizedHref;
  return WINDOWS_DRIVE_PATH_REGEX.test(rewrittenHref)
    ? rewrittenHref.replaceAll("\\", "/")
    : rewrittenHref;
}

interface MarkdownFileLinkSource {
  readonly source: string;
  readonly meta: MarkdownFileLinkMeta;
}

/**
 * Candidate file links in a message, keyed as the renderer looks them up. A fast scan, so it can
 * include links the renderer never shows, such as ones inside code blocks.
 */
export function markdownFileLinkSources(
  text: string,
  cwd: string | undefined,
  baseDir: string | undefined = cwd,
): { hrefs: MarkdownFileLinkSource[]; spans: MarkdownFileLinkSource[] } {
  const hrefs = extractMarkdownLinkHrefs(renderCodexInlineDirectivesAsMarkdown(text)).flatMap(
    (href) => {
      if (parseComposerContextHref(href)) return [];
      const source = normalizeMarkdownLinkHrefKey(decodeMarkdownLinkEscapes(href));
      const meta = resolveMarkdownFileLinkMeta(source, cwd, baseDir);
      return meta ? [{ source, meta }] : [];
    },
  );
  const spans = extractInlineCodeSpans(text).flatMap((source) => {
    const meta = resolveInlineCodeFileLinkMeta(source, cwd, baseDir);
    return meta ? [{ source, meta }] : [];
  });
  return { hrefs, spans };
}

export function isLocalEditorFileHref(href: string): boolean {
  try {
    return isLocalEditorFileUrl(new URL(href));
  } catch {
    return false;
  }
}

export function resolveInlineCodeFileLinkMeta(
  codeText: string,
  cwd?: string,
  baseDir: string | undefined = cwd,
): MarkdownFileLinkMeta | null {
  const candidate = inlineCodeFilePathCandidate(codeText);
  if (candidate === null) return null;

  return resolveMarkdownFileLinkMeta(
    candidate,
    cwd,
    inlineCodePathNamesFromWorkspaceRoot(candidate, cwd, baseDir) ? cwd : baseDir,
  );
}

function inlineCodePathNamesFromWorkspaceRoot(
  candidate: string,
  cwd: string | undefined,
  baseDir: string | undefined,
): boolean {
  if (!cwd || !baseDir || !isRelativeFilePath(candidate)) return false;
  if (/^(?:~|\.{1,2})\//.test(candidate)) return false;
  if (!splitFilePathPosition(candidate).path.includes("/")) return false;
  return workspaceRelativeFilePath(baseDir, cwd) !== null;
}

export function resolveMarkdownFileLinkMeta(
  href: string | undefined,
  cwd?: string,
  baseDir: string | undefined = cwd,
): MarkdownFileLinkMeta | null {
  const targetPath = resolveMarkdownFileLinkTarget(href, cwd, baseDir);
  if (!targetPath) return null;
  const source = href ? parseMarkdownFileLink(href) : null;
  return {
    ...buildFileLinkMetaFromTarget(targetPath, cwd),
    ...(source?.endLine !== undefined ? { endLine: source.endLine } : {}),
    workspaceLookupPath:
      source !== null &&
      !isAbsolutePath(source.path) &&
      baseDir !== undefined &&
      workspaceRelativeFilePath(baseDir, cwd) === "."
        ? source.path
        : null,
  };
}

function buildFileLinkMetaFromTarget(targetPath: string, cwd?: string) {
  const { path, line, column } = splitFilePathPosition(targetPath);
  return {
    filePath: path,
    targetPath,
    displayPath: formatWorkspaceRelativePath(targetPath, cwd),
    workspaceRelativePath: workspaceRelativeFilePath(path, cwd),
    basename: fileBasename(path),
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
  };
}

/** A chip's copy targets: the link's own path, never a file found in its place. */
export function markdownFileCopyPaths(meta: MarkdownFileLinkMeta) {
  return {
    fullPath: meta.targetPath,
    relativePath: formatFilePathPosition({
      ...meta,
      path: meta.workspaceRelativePath ?? meta.filePath,
    }),
  };
}
