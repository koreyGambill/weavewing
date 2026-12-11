import { scopeProjectRef } from "@weave/client-runtime/environment";
import { messageThreadParent } from "@weave/client-runtime/user-message";
import type { ThreadContextRecord, ProjectId, EnvironmentId, ThreadId } from "@weave/contracts";
import { Link } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import { use } from "react";

import { useProjectPresentation } from "~/hooks/useSidebarProjectGroups";
import { ThreadOpenerContext } from "~/lib/sideChatPane";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";
import { ThreadGlyph } from "./ThreadGlyph";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

type ThreadChipRecord = Pick<ThreadContextRecord, "environmentId" | "threadId" | "title">;

function useThreadContextMetadata(record: ThreadChipRecord | null, projectId?: ProjectId | null) {
  const shell = useQuietThreadShell(record);
  const lookup = useEnvironmentQuery(
    record !== null && shell === null && projectId === undefined
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId: record.environmentId,
          input: { threadIds: [record.threadId] },
        })
      : null,
  );
  const metadata = record ? lookup.data?.[record.threadId] : undefined;
  return {
    shell,
    metadata,
    projectId: shell?.projectId ?? projectId ?? metadata?.projectId,
    title: shell?.title?.trim() || metadata?.title.trim() || record?.title || "Thread",
  };
}

/** Resolve the two titles shown on cross-thread message rows. */
export function useMessageThreadMetadata(record: ThreadChipRecord | null) {
  const target = useThreadContextMetadata(record);
  const parent = messageThreadParent(record, target.shell, target.metadata?.subagentParent);
  const parentRecord = parent && { ...parent, title: parent.title ?? "" };
  const parentTarget = useThreadContextMetadata(parentRecord);
  const parentTitle = parentTarget.shell?.title.trim() || parentTarget.metadata?.title.trim();
  return {
    ...target,
    parent: parent && parentTitle ? { ...parent, title: parentTitle } : parent,
  };
}

export function ThreadContextChip(props: {
  record: ThreadChipRecord;
  projectId?: ProjectId | null;
  copyMarkdown?: string;
  unreadable?: boolean;
  icon?: "thread";
  onOpenThread?: (threadId: ThreadId, environmentId: EnvironmentId) => void;
}) {
  const { environmentId, threadId } = props.record;
  const { shell, projectId, title } = useThreadContextMetadata(props.record, props.projectId);
  const projectRef = projectId ? scopeProjectRef(environmentId, projectId) : null;
  const project = useProject(projectRef);
  const projectPresentation = useProjectPresentation(projectRef);
  const chatOpener = use(ThreadOpenerContext);
  const onOpenThread = props.onOpenThread ?? chatOpener;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ContextChip
            kind="thread"
            {...(props.unreadable ? { state: "invalid" as const } : {})}
            render={
              <Link
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId }}
                draggable={false}
                onClick={(event) => {
                  if (
                    onOpenThread &&
                    !event.defaultPrevented &&
                    event.button === 0 &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.shiftKey &&
                    !event.altKey
                  ) {
                    event.preventDefault();
                    onOpenThread(threadId, environmentId);
                  }
                }}
              />
            }
            aria-label={`Thread, ${title}`}
            data-markdown-copy={props.copyMarkdown}
            className="no-underline"
          >
            {props.icon === "thread" || shell ? (
              <ThreadGlyph
                threadId={threadId}
                seed={shell?.glyphSeed}
                className="size-[1em] self-center"
              />
            ) : project ? (
              <ProjectFavicon
                project={projectPresentation?.icon ?? project}
                className="size-[1em] self-center"
              />
            ) : (
              <MessagesSquareIcon />
            )}
            <ContextChipLabel>{title}</ContextChipLabel>
          </ContextChip>
        }
      />
      <TooltipPopup side="top">
        {props.unreadable
          ? "On another machine, so this machine's agent can't read it. Remove it or switch back to send."
          : "Open thread"}
      </TooltipPopup>
    </Tooltip>
  );
}
