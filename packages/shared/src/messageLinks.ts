import { parseComposerContextHref } from "./composerContextReferences.ts";
import {
  inlineCodeFilePathCandidate,
  normalizeMarkdownLinkHrefKey,
  resolveMarkdownFileLink,
} from "./markdownLinks.ts";
import { chatMarkdownImageSources, chatMarkdownLinkSources } from "./markdownPipeline.ts";
import {
  isHostPath,
  fileBasename,
  isWindowsAbsolutePath,
  normalizeProjectPathForComparison,
  stripSlashPrefixedWindowsDrive,
  workspaceRelativeFilePath,
} from "./path.ts";
import { messageWebLinks, type WebLinkService } from "./workspaceMarks.ts";

export type MessageLinkKind = "file" | "github" | "linear" | "slack" | "notion" | "web" | "ticket";

export interface MessageLinkMention {
  readonly kind: MessageLinkKind;
  /**
   * The canonical URL, a file's workspace-relative path (its host path outside the workspace), or
   * a Bitwing ticket key.
   */
  readonly target: string;
  /**
   * Identifies the link across spellings. A workspace-relative file's identity holds only within
   * one workspace, so callers qualify it with that workspace.
   */
  readonly identity: string;
  /** The target is a path relative to the thread's workspace, not a host path. */
  readonly workspaceRelative: boolean;
  readonly line?: number;
  readonly endLine?: number;
  readonly label?: string;
}

export const PICTURE_LINK_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg"];

export const isPictureLinkPath = (target: string) =>
  PICTURE_LINK_EXTENSIONS.some((extension) => target.toLowerCase().endsWith(`.${extension}`));

export function indexedLinkTitle(kind: string, target: string): string {
  if (kind !== "file") return target.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");
  return isPictureLinkPath(target)
    ? fileBasename(target)
    : target.split(/[\\/]/).filter(Boolean).slice(-2).join("/");
}

const credentialPath = /(?:^|\/)api\/(?:assets|attachments\/upload|handoff-blobs|hooks)\//i;

function indexableWebUrl(raw: string): string | null {
  const url = URL.parse(raw);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (url.username || url.password || credentialPath.test(url.pathname)) return null;
  if (isPictureLinkPath(url.pathname) && (url.search || url.hash)) return null;
  if (
    [...url.searchParams.keys()].some((key) =>
      /token|secret|signature|credential|^key$|^sig$|^dpop$|^wsTicket$|^auth$/i.test(key),
    )
  )
    return null;
  return url.href;
}

const SERVICE_KINDS: Record<WebLinkService, MessageLinkKind> = {
  GitHub: "github",
  Linear: "linear",
  Slack: "slack",
  Notion: "notion",
  Other: "web",
};

function fileMention(
  resolved: ReturnType<typeof resolveMarkdownFileLink>,
  cwd: string | undefined,
): MessageLinkMention | null {
  if (resolved === null) return null;
  const { path, line, endLine } = resolved.position;
  const relative = workspaceRelativeFilePath(path, cwd);
  const target = relative ?? (isHostPath(path) ? path : null);
  if (target === null) return null;
  // A Windows workspace compares its paths case-insensitively, as its host paths compare.
  const windowsWorkspace =
    cwd !== undefined && isWindowsAbsolutePath(stripSlashPrefixedWindowsDrive(cwd));
  return {
    kind: "file",
    target,
    identity:
      relative === null
        ? normalizeProjectPathForComparison(stripSlashPrefixedWindowsDrive(target))
        : windowsWorkspace
          ? relative.toLowerCase()
          : relative,
    workspaceRelative: relative !== null,
    ...(line === undefined ? {} : { line }),
    ...(endLine === undefined ? {} : { endLine }),
  };
}

/** The distinct Bitwing ticket keys, such as `BW-12`, a message's text names, in order. */
export function messageTicketKeys(text: string): ReadonlyArray<string> {
  return [...new Set(Array.from(text.matchAll(/\bBW-\d+\b/g), ([key]) => key))];
}

/**
 * The links one message names, as Links lists them: web URLs found as the thread's marks find
 * them, the file links its rendered markdown shows, resolved against `cwd`, then the Bitwing
 * ticket keys its text names. Each link and cited range appears once, in order of appearance.
 */
export function messageLinkMentions(
  text: string,
  options: { readonly cwd: string | undefined; readonly userMessage: boolean },
): ReadonlyArray<MessageLinkMention> {
  const mentions: MessageLinkMention[] = [];
  const seen = new Set<string>();
  const add = (mention: MessageLinkMention | null, name?: string) => {
    if (mention === null) return;
    const key = `${mention.kind}\u0000${mention.identity}\u0000${mention.line ?? ""}-${mention.endLine ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    const label = name?.replace(/\s+/g, " ").trim().slice(0, 200);
    mentions.push(
      label &&
        label !== mention.target &&
        label !== indexedLinkTitle(mention.kind, mention.target) &&
        !(mention.kind === "file" && label === fileBasename(mention.target)) &&
        !/https?:\/\//i.test(label)
        ? { ...mention, label }
        : mention,
    );
  };
  const { inlineCode, references } = chatMarkdownLinkSources(text, {
    userMessage: options.userMessage,
  });
  const remoteImageUrls = new Set(
    [
      ...references.filter((reference) => reference.image).map((reference) => reference.href),
      ...(/<img\b/i.test(text) ? chatMarkdownImageSources(text) : []),
    ].flatMap((href) => {
      const url = URL.parse(href);
      return url && /^https?:$/u.test(url.protocol) ? [url.href] : [];
    }),
  );
  const names = new Map(
    references
      .filter(({ image }) => !image)
      .flatMap(({ href, label }) => {
        const url = indexableWebUrl(href);
        return url && label ? [[url, label] as const] : [];
      }),
  );
  for (const { url, service } of messageWebLinks(text)) {
    if (remoteImageUrls.has(url) || indexableWebUrl(url) === null) continue;
    add(
      { kind: SERVICE_KINDS[service], target: url, identity: url, workspaceRelative: false },
      names.get(url),
    );
  }
  for (const { href, image, label } of references) {
    if (
      parseComposerContextHref(href) ||
      credentialPath.test(href) ||
      (image && /^(?:https?:)?\/\/|[?#]/i.test(href))
    )
      continue;
    add(
      fileMention(
        resolveMarkdownFileLink(normalizeMarkdownLinkHrefKey(href), options.cwd),
        options.cwd,
      ),
      label,
    );
  }
  for (const span of inlineCode) {
    const candidate = inlineCodeFilePathCandidate(span);
    if (candidate !== null && !credentialPath.test(candidate))
      add(fileMention(resolveMarkdownFileLink(candidate, options.cwd), options.cwd));
  }
  for (const key of messageTicketKeys(text)) {
    add({ kind: "ticket", target: key, identity: key, workspaceRelative: false });
  }
  return mentions;
}
