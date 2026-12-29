import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  PROMPT_SECTION_MAX_BYTES,
  promptSectionBytes,
  type EnvironmentId,
  type PromptSectionEdit,
} from "@weave/contracts";
import { parseDiffFromFile } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useState } from "react";
import { create } from "zustand";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { resolveDiffThemeName } from "../../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { useManagedPolicy } from "../../state/managedPolicy";
import { useEnvironmentScope } from "../../state/session";
import { ManagedNotice } from "../ManagedPolicy";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import {
  PROMPT_SECTION_COPY,
  promptSectionState,
  savedPromptSection,
  type SuggestedSection,
} from "./promptSections.logic";

// Leaving Settings or choosing another computer unmounts the editor before the text is saved.
const usePromptSectionDrafts = create<Readonly<Record<string, string | undefined>>>(() => ({}));

/** The parts of Weavewing's prompt a person can replace, each beside today's suggestion. */
export function PromptSectionRows({
  environmentId,
  sections,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly sections: ReadonlyArray<SuggestedSection>;
  readonly onSaved: () => void;
}) {
  const edits = useEnvironmentSettings(environmentId, (settings) => settings.promptSectionEdits);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const policy = useManagedPolicy(environmentId);
  return (
    <div className="border-t border-border/60">
      <p className="px-4 py-2.5 text-xs text-muted-foreground">
        Your version applies to new sessions. A thread that is already open takes it when its
        session next opens; in Cursor, only once its conversation has been compacted. Pi gets only
        Questions; Muse, helper threads and sessions without waiting cards get neither section.
      </p>
      <ul className="divide-y divide-border/60 border-t border-border/60">
        {sections.map((section) => (
          <PromptSectionRow
            key={section.id}
            draftKey={`${environmentId}:${section.id}`}
            section={section}
            edit={edits[section.id]}
            canWrite={canWrite}
            managedBy={
              isManagedSettingPath(policy, `promptSectionEdits.${section.id}`)
                ? policy?.organization
                : undefined
            }
            onChange={(edit, onStored) =>
              updateSettings(
                { promptSectionEdits: { [section.id]: edit } },
                {
                  onSaved: () => {
                    onStored?.();
                    onSaved();
                  },
                },
              )
            }
          />
        ))}
      </ul>
    </div>
  );
}

function PromptSectionRow({
  draftKey,
  section,
  edit,
  canWrite: hasScope,
  managedBy,
  onChange,
}: {
  readonly draftKey: string;
  readonly section: SuggestedSection;
  readonly edit: PromptSectionEdit | undefined;
  readonly canWrite: boolean;
  readonly managedBy: string | undefined;
  readonly onChange: (edit: PromptSectionEdit | null, onStored?: () => void) => void;
}) {
  const copy = PROMPT_SECTION_COPY[section.id];
  const state = promptSectionState(edit, section);
  const [open, setOpen] = useState(false);
  const canWrite = hasScope && managedBy === undefined;
  const stored = usePromptSectionDrafts((drafts) => drafts[draftKey]);
  const draft = canWrite ? (stored ?? null) : null;
  const setDraft = (text: string | undefined) =>
    usePromptSectionDrafts.setState({ [draftKey]: text });
  return (
    <li className="flex flex-col gap-2 px-4 py-2" aria-label={copy.title}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{copy.title}</span>
        {edit === undefined ? (
          <span className="text-xs text-muted-foreground">Weavewing&apos;s suggestion</span>
        ) : (
          <Badge variant="secondary">{state.sends === "nothing" ? "Left out" : "Yours"}</Badge>
        )}
        {state.notice && <Badge variant="warning">The suggestion has changed</Badge>}
        <span className="flex-1" />
        {draft === null && (
          <Button
            size="xs"
            variant="ghost"
            disabled={!canWrite}
            onClick={() => setDraft(edit?.text ?? section.suggestion)}
          >
            Edit
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Hide" : edit === undefined ? "Inspect" : "Compare"}
        </Button>
      </div>
      {managedBy !== undefined && <ManagedNotice>Managed by {managedBy}.</ManagedNotice>}
      {state.tooLong && (
        <p role="alert" className="text-xs text-warning-foreground">
          Your text in the settings file is over {PROMPT_SECTION_MAX_BYTES.toLocaleString()} bytes,
          so agents get the suggestion. Shorten it to use it.
        </p>
      )}
      {draft === null && state.sends === "nothing" && (
        <p className="text-xs text-muted-foreground">Agents get no rules here. {copy.lost}</p>
      )}
      {draft !== null && (
        <PromptSectionEditor
          title={copy.title}
          lost={copy.lost}
          draft={draft}
          onDraft={setDraft}
          onCancel={() => setDraft(undefined)}
          onSave={() =>
            onChange(savedPromptSection(draft, section), () => {
              // What was typed while saving is not saved yet.
              if (usePromptSectionDrafts.getState()[draftKey] === draft) setDraft(undefined);
            })
          }
        />
      )}
      {open &&
        (edit === undefined ? (
          <pre className="max-h-60 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-xs whitespace-pre-wrap break-words">
            {section.suggestion}
          </pre>
        ) : (
          <PromptSectionComparison edit={edit} section={section} moved={state.moved} />
        ))}
      {edit !== undefined && draft === null && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Button size="xs" variant="outline" disabled={!canWrite} onClick={() => onChange(null)}>
            Back to the suggestion
          </Button>
          {state.notice && (
            <>
              <Button
                size="xs"
                variant="outline"
                disabled={!canWrite}
                onClick={() => onChange({ ...edit, keptOver: section.revision })}
              >
                Keep mine
              </Button>
              <span>Keep mine hides this notice until the suggestion changes again.</span>
            </>
          )}
        </div>
      )}
    </li>
  );
}

function PromptSectionEditor({
  title,
  lost,
  draft,
  onDraft,
  onCancel,
  onSave,
}: {
  readonly title: string;
  readonly lost: string;
  readonly draft: string;
  readonly onDraft: (text: string) => void;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  const bytes = promptSectionBytes(draft.trim());
  const tooLong = bytes > PROMPT_SECTION_MAX_BYTES;
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        aria-label={`Your text for ${title}`}
        className="max-h-96"
        value={draft}
        onChange={(event) => onDraft(event.target.value)}
      />
      {bytes === 0 && (
        <p className="text-xs text-muted-foreground">Saving this empty leaves it out. {lost}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" disabled={tooLong} onClick={onSave}>
          Save
        </Button>
        <Button size="xs" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <span
          role={tooLong ? "alert" : undefined}
          className={
            tooLong
              ? "text-xs text-destructive-foreground"
              : "text-xs text-muted-foreground tabular-nums"
          }
        >
          {bytes.toLocaleString()} of {PROMPT_SECTION_MAX_BYTES.toLocaleString()} bytes
          {tooLong && ". Shorten it to save."}
        </span>
      </div>
    </div>
  );
}

function PromptSectionComparison({
  edit,
  section,
  moved,
}: {
  readonly edit: PromptSectionEdit;
  readonly section: SuggestedSection;
  readonly moved: boolean;
}) {
  const appearance = useRenderedAppearance();
  const [view, setView] = useState<"yours" | "since">("yours");
  const since = moved && view === "since";
  const [before, after] = since
    ? [edit.basedOn ?? "", section.suggestion]
    : [section.suggestion, edit.text];
  return (
    <div className="flex flex-col gap-2">
      {moved && (
        <ToggleGroup
          size="xs"
          variant="outline"
          value={[view]}
          onValueChange={([next]) => {
            if (next === "yours" || next === "since") setView(next);
          }}
        >
          <ToggleGroupItem value="yours">Your version</ToggleGroupItem>
          <ToggleGroupItem value="since">Since your edit</ToggleGroupItem>
        </ToggleGroup>
      )}
      <p className="text-xs text-muted-foreground">
        {since
          ? "Red is the suggestion you started from; green is today's."
          : "Red is only in today's suggestion; green is only in yours."}
      </p>
      <div className="max-h-96 overflow-auto rounded-md border text-xs">
        <FileDiff
          fileDiff={parseDiffFromFile(
            { name: "section.md", contents: `${before}\n` },
            { name: "section.md", contents: after === "" ? "" : `${after}\n` },
            { context: Infinity },
          )}
          options={{
            diffStyle: "unified",
            lineDiffType: "word",
            theme: resolveDiffThemeName(appearance),
            overflow: "wrap",
            disableFileHeader: true,
            disableLineNumbers: true,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
          }}
        />
      </div>
    </div>
  );
}
