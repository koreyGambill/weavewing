import { sourceControlClients } from "@weave/client-runtime/source-control-clients";
import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@weave/contracts";
import { EllipsisIcon, ExternalLinkIcon, LinkIcon } from "lucide-react";

import { useOpenLink } from "~/browser/useOpenLink";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { SourceControlIconArtwork } from "~/components/SourceControlIconArtwork";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { sourceControlEnvironment } from "~/state/sourceControl";

import {
  type FileLinkState,
  type FileRemoteAction,
  fileLinkRanges,
  resolveFileRangeActions,
  resolveFileRemoteActions,
} from "@weave/client-runtime/file-remote-actions";
import { FileSurfaceAction } from "./fileSurfaceChrome";

/** The file as the file reader takes it: a workspace-relative path with its workspace, or a host path. */
export interface FileLinkTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  /** Null when the surface shows no single file. */
  readonly path: string | null;
  readonly line?: number | undefined;
  readonly endLine?: number | undefined;
}

/** Null when the surface shows no file or this connection cannot read files. */
export function useFileLinkState(target: FileLinkTarget): {
  readonly state: FileLinkState | null;
  readonly provider: string | null;
} {
  const canRead = useEnvironmentScope(target.environmentId, AuthFilesystemReadScope);
  const query = useEnvironmentQuery(
    canRead && target.path !== null
      ? sourceControlEnvironment.fileLink({
          environmentId: target.environmentId,
          input: {
            path: target.path,
            ...(target.cwd ? { cwd: target.cwd } : {}),
            ...(target.line === undefined ? {} : { line: target.line }),
            ...(target.endLine === undefined ? {} : { endLine: target.endLine }),
          },
        })
      : null,
  );
  if (!canRead || target.path === null) return { state: null, provider: null };
  const link = query.data;
  return {
    state:
      link !== null
        ? { status: "ready", link }
        : query.error !== null
          ? { status: "failed" }
          : { status: "loading" },
    provider: link?._tag === "Available" ? link.provider : null,
  };
}

/** Opens a link the way chat links open, or copies it. */
export function useRunFileRemoteAction(threadRef: ScopedThreadRef | null | undefined) {
  const openLink = useOpenLink(threadRef);
  const { copyToClipboard } = useCopyToClipboard<string>({
    target: "link",
    onCopy: (label) => toastManager.add({ type: "success", title: `Copied ${label}` }),
    onError: (error) =>
      toastManager.add({ type: "error", title: "Could not copy link", description: error.message }),
  });
  return (action: FileRemoteAction, event?: { metaKey: boolean; ctrlKey: boolean }) => {
    if (action.url === null || action.disabledReason !== null) return;
    if (action.kind === "copy") {
      copyToClipboard(action.url, action.label.replace(/^Copy /u, ""));
      return;
    }
    void openLink(action.url, event ? { event } : {}).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Could not open link",
        description: error instanceof Error ? error.message : undefined,
      }),
    );
  };
}

function ForgeIcon(props: { readonly provider: string | null; readonly className: string }) {
  const artwork = props.provider === null ? null : sourceControlClients.get(props.provider).icon;
  return artwork === null ? (
    <ExternalLinkIcon className={props.className} />
  ) : (
    <SourceControlIconArtwork icon={artwork} className={props.className} />
  );
}

/**
 * The header's forge buttons, or with `overflow` its More file actions menu, which sits at the
 * end of the core group.
 */
export function FileRemoteHeaderActions(props: {
  readonly actions: ReadonlyArray<FileRemoteAction>;
  readonly provider: string | null;
  readonly threadRef: ScopedThreadRef | null | undefined;
  readonly overflow?: boolean;
}) {
  const run = useRunFileRemoteAction(props.threadRef);
  const placement = props.overflow === true ? "overflow" : "header";
  const actions = props.actions.filter((action) => action.placement === placement);
  if (placement === "header") {
    return actions.map((action) => (
      <FileSurfaceAction
        key={action.id}
        label={action.label}
        detail={action.detail}
        disabledReason={action.disabledReason}
        onPress={() => run(action)}
      >
        <ForgeIcon provider={props.provider} className="size-3.5" />
      </FileSurfaceAction>
    ));
  }
  if (actions.length === 0) return null;
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  type="button"
                  className="shrink-0"
                  variant="ghost"
                  size="icon-micro"
                  aria-label="More file actions"
                />
              }
            />
          }
        >
          <EllipsisIcon className="size-3.5" />
        </TooltipTrigger>
        <TooltipPopup>More file actions</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <FileRemoteMenuItems actions={actions} onRun={run} />
      </MenuPopup>
    </Menu>
  );
}

function MenuNote({ children }: { readonly children: string }) {
  return <p className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">{children}</p>;
}

/** Menu rows for remote actions; a disabled row shows its reason, since rows have no tooltip. */
function FileRemoteMenuItems(props: {
  readonly actions: ReadonlyArray<FileRemoteAction>;
  readonly onRun: (action: FileRemoteAction) => void;
}) {
  const [first, ...others] = props.actions;
  // Said once for all of them, rather than four times in grey.
  if (first?.disabledReason && others.every((one) => one.disabledReason === first.disabledReason))
    return <MenuNote>{first.disabledReason}</MenuNote>;
  return props.actions.map((action) => (
    <MenuItem
      key={action.id}
      disabled={action.disabledReason !== null}
      onClick={() => props.onRun(action)}
    >
      {action.kind === "copy" ? <LinkIcon /> : <ExternalLinkIcon />}
      <MenuItemLabel>{action.label}</MenuItemLabel>
      {(action.disabledReason ?? action.detail) ? (
        <MenuItemDetail>{action.disabledReason ?? action.detail}</MenuItemDetail>
      ) : null}
    </MenuItem>
  ));
}

/**
 * Forge rows for a file row's menu; it reads git only while the menu is open. One cited range
 * goes into the links; several each get their own open and copy pair.
 */
export function FileRemoteMenuSection(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly path: string;
  readonly ranges: ReadonlyArray<{ readonly line: number; readonly endLine?: number }>;
  readonly formatRange: (range: { readonly line: number; readonly endLine?: number }) => string;
  readonly threadRef: ScopedThreadRef;
}) {
  const ranges = fileLinkRanges(props.ranges);
  const link = useFileLinkState({
    environmentId: props.environmentId,
    cwd: props.cwd,
    path: props.path,
    line: ranges.main?.line,
    endLine: ranges.main?.endLine,
  });
  const run = useRunFileRemoteAction(props.threadRef);
  if (link.state === null) return null;
  return (
    <>
      <MenuSeparator />
      <FileRemoteMenuItems actions={resolveFileRemoteActions(link.state)} onRun={run} />
      {ranges.each.map((range) => (
        <FileRangeMenuItems key={props.formatRange(range)} {...props} range={range} onRun={run} />
      ))}
    </>
  );
}

function FileRangeMenuItems(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | undefined;
  readonly path: string;
  readonly range: { readonly line: number; readonly endLine?: number };
  readonly formatRange: (range: { readonly line: number; readonly endLine?: number }) => string;
  readonly onRun: (action: FileRemoteAction) => void;
}) {
  const link = useFileLinkState({
    environmentId: props.environmentId,
    cwd: props.cwd,
    path: props.path,
    line: props.range.line,
    endLine: props.range.endLine,
  });
  if (link.state === null) return null;
  return (
    <FileRemoteMenuItems
      actions={resolveFileRangeActions(link.state, props.formatRange(props.range))}
      onRun={props.onRun}
    />
  );
}
