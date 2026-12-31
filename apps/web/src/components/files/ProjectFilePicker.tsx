import { useAtomValue } from "@effect/atom-react";
import { useState, type ReactNode } from "react";

import { useActiveProjectTarget, type ActiveProjectTarget } from "~/hooks/useActiveProjectTarget";
import { useTheme } from "~/hooks/useTheme";
import { useRightPanelStore, type FileLineReveal } from "~/rightPanelStore";
import { primaryServerKeybindingsAtom } from "~/state/server";

import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { CommandPaletteContent } from "../CommandPaletteContent";
import { type CommandPaletteActionItem } from "../CommandPalette.logic";
import { CommandPaletteEmptyState, CommandPaletteResults } from "../CommandPaletteResults";
import { buildLookInCommandsItem } from "../lookInCommandsItem";
import { useEnterAfterSearch } from "../useEnterAfterSearch";
import {
  getProjectFilePickerMatches,
  PROJECT_FILE_PICKER_RESULT_LIMIT,
} from "./ProjectFilePicker.logic";
import { useProjectFilePickerQuery } from "./projectFilesQueryState";

interface ProjectFilePickerProps {
  readonly query?: string;
  readonly initialQuery?: string;
  /** Where the picked file opens, such as a missing chat link's line range. */
  readonly reveal?: FileLineReveal;
  readonly onQueryChange?: (query: string) => void;
  readonly setOpen: (open: boolean) => void;
  /** Whether a search without results offers the same words in the command list. */
  readonly offerCommands?: boolean;
}

function HighlightedFuzzyText(props: {
  readonly active: boolean;
  readonly indices: ReadonlyArray<number>;
  readonly value: string;
}) {
  if (!props.active) return props.value;

  const parts: ReactNode[] = [];
  let start = 0;
  for (const index of props.indices) {
    if (start < index) parts.push(props.value.slice(start, index));
    parts.push(
      <strong className="font-semibold text-foreground" key={index}>
        {props.value[index]}
      </strong>,
    );
    start = index + 1;
  }
  if (start < props.value.length) parts.push(props.value.slice(start));

  return <span className="text-muted-foreground">{parts}</span>;
}

function getEmptyStateMessage(query: string, error: string | null, isPending: boolean): string {
  if (error) return error;
  const isSearching = query.trim().length > 0;
  if (isPending) return isSearching ? "Searching workspace files…" : "Indexing workspace files…";
  return isSearching ? "No matching files." : "No files found.";
}

function EmptyProjectFilePicker(props: ProjectFilePickerProps) {
  return (
    <CommandPaletteContent
      aria-label="File picker"
      escapeLabel="Close"
      footerActionLabel="Open file"
      inputProps={{ placeholder: "Search files…" }}
      mode="none"
      testId="project-file-picker"
      value={props.query ?? ""}
      onValueChange={props.onQueryChange}
    >
      <div className="py-10 text-center text-sm text-muted-foreground">
        Open a project to search its files.
      </div>
    </CommandPaletteContent>
  );
}

function OpenProjectFilePicker(props: ProjectFilePickerProps & { target: ActiveProjectTarget }) {
  const { target } = props;
  const [localQuery, setLocalQuery] = useState(props.initialQuery ?? "");
  const query = props.query ?? localQuery;
  const setQuery = props.onQueryChange ?? setLocalQuery;
  const [highlightedItemValue, setHighlightedItemValue] = useState<string | null>(null);
  const result = useProjectFilePickerQuery(
    target.environmentId,
    target.cwd,
    query,
    PROJECT_FILE_PICKER_RESULT_LIMIT,
  );
  const { resolvedTheme } = useTheme();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const matches = getProjectFilePickerMatches(result.entries, result.matchedQuery);
  const hasMatchedQuery = /\S/.test(result.matchedQuery);
  const items: CommandPaletteActionItem[] = matches.map((match) => ({
    kind: "action",
    value: `file:${match.path}`,
    searchTerms: [match.name, match.path],
    title: (
      <HighlightedFuzzyText
        active={hasMatchedQuery}
        value={match.name}
        indices={match.nameMatchIndices}
      />
    ),
    description: (
      <HighlightedFuzzyText
        active={hasMatchedQuery}
        value={match.path}
        indices={match.pathMatchIndices}
      />
    ),
    icon: <PierreEntryIcon pathValue={match.path} kind="file" theme={resolvedTheme} />,
    run: async () => {
      useRightPanelStore.getState().openFile(target.threadRef, match.path, props.reveal);
    },
  }));

  const execute = (item: CommandPaletteActionItem) => {
    if (!item.keepOpen) props.setOpen(false);
    void item.run();
  };
  const enterAfterSearch = useEnterAfterSearch(query, result.isPending, () => {
    if (items[0]) execute(items[0]);
  });

  const emptyStateMessage = getEmptyStateMessage(query, result.error, result.isPending);
  const lookInCommandsItem =
    props.offerCommands && items.length === 0 && !result.isPending
      ? buildLookInCommandsItem(query)
      : null;
  const groups = lookInCommandsItem
    ? [{ value: "commands", label: "", items: [lookInCommandsItem] }]
    : items.length > 0
      ? [{ value: "project-files", label: target.projectName, items }]
      : [];

  return (
    <CommandPaletteContent
      aria-label="File picker"
      autoHighlight="always"
      escapeLabel="Close"
      footerActionLabel={lookInCommandsItem ? "Look in commands" : "Open file"}
      inputProps={{
        placeholder: "Search files…",
        onKeyDown: (event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
            return;
          if (/\S/.test(query) && enterAfterSearch()) event.preventDefault();
        },
      }}
      mode="none"
      onItemHighlighted={(value) => {
        setHighlightedItemValue(typeof value === "string" ? value : null);
      }}
      onValueChange={(value) => {
        setHighlightedItemValue(null);
        setQuery(value);
      }}
      panelSize="tall-list"
      testId="project-file-picker"
      value={query}
    >
      {lookInCommandsItem ? (
        <CommandPaletteEmptyState emptyStateMessage={emptyStateMessage} isActionsOnly={false} />
      ) : null}
      <CommandPaletteResults
        groups={groups}
        highlightedItemValue={highlightedItemValue}
        isActionsOnly={false}
        keybindings={keybindings}
        onExecuteItem={(item) => {
          if (item.kind === "action") execute(item);
        }}
        emptyStateMessage={emptyStateMessage}
      />
    </CommandPaletteContent>
  );
}

export function ProjectFilePicker(props: ProjectFilePickerProps) {
  const target = useActiveProjectTarget();

  if (!target) {
    return <EmptyProjectFilePicker {...props} />;
  }

  return <OpenProjectFilePicker {...props} target={target} />;
}
