import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type LibraryPinnedThing,
  type ScopedThreadRef,
} from "@weave/contracts";
import * as Option from "effect/Option";
import { GlobeIcon, PinIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useStore } from "zustand";

import {
  FILES_REFUSED,
  type ThreadFileProblem,
  threadFileUnavailable,
} from "../../hooks/useOpenThreadFile";
import { environmentConnected, type EnvironmentPresentation } from "../../state/environments";
import {
  answeredPins,
  keepPins,
  keptPins,
  libraryPinsUpdate,
  readKeptPins,
  useLibraryPinsUpdate,
} from "../../state/libraryPins";
import { environmentProjects } from "../../state/projects";
import { environmentSession, sessionHasScope, usePreparedConnection } from "../../state/session";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { CheckedLabel } from "../ToolFilterMenuTrigger";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { type LibraryViewed, ThingIcon, ThingTitle } from "./LibraryThing";
import { entryOfPin, pinKind, pinsNow, type ShownPin } from "./libraryPins.logic";

const EVERYWHERE = "everywhere";
const HERE = "here";
/** Pins shown before "Show all", so they never push the list itself out of sight. */
const PINS_AT_FIRST = 4;

/** The pins for this thread, or without one those everywhere, of every computer, also those away. */
export function usePins(
  here: ScopedThreadRef | null,
  computers: ReadonlyArray<EnvironmentPresentation>,
): ReadonlyArray<ShownPin> {
  const servers = computers.filter(
    (computer) =>
      environmentConnected(computer) &&
      computer.serverConfig?.environment.capabilities.libraryPins === true,
  );
  const answers = useAtomValue(
    answeredPins(
      here,
      servers.map(({ environmentId }) => environmentId),
    ),
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- saves what the servers answered for when one is offline
  useEffect(() => keepPins(answers), [answers]);
  const lists = useStore(keptPins, (state) => state.lists);
  return computers.flatMap((computer) => {
    const { environmentId, label } = computer;
    const answer = answers.find((one) => one.environmentId === environmentId);
    if (!answer && environmentConnected(computer)) return [];
    const threadId = here?.environmentId === environmentId ? here.threadId : undefined;
    const { pins, away } = pinsNow(answer, readKeptPins(lists, environmentId, threadId), label);
    return pins.map((pin) => ({ environmentId, pin, away }));
  });
}

/** Pins a thing in this thread or everywhere, moves it between them, or lets it go. */
export function PinButton({
  thing,
  environmentId,
  pin,
  threadRef,
}: {
  readonly thing: LibraryPinnedThing;
  /** The computer the thing is on, which keeps its pins. */
  readonly environmentId: EnvironmentId;
  readonly pin: ShownPin["pin"] | undefined;
  /** The thread the Library is open on. */
  readonly threadRef: ScopedThreadRef;
}) {
  const update = useLibraryPinsUpdate();
  const allowed = useAtomValue(libraryPinsUpdate.permissionAtom(environmentId));
  if (!allowed) return null;
  // A server keeps only what is on its own computer.
  const canPinHere = threadRef.environmentId === environmentId;
  const said =
    pin === undefined
      ? "Pin"
      : pin.pinnedIn === null
        ? "Pinned everywhere"
        : "Pinned in this thread";
  const pinTo = async (pinnedIn: LibraryPinnedThing["threadId"] | null) => {
    const result = await update(environmentId, {
      _tag: "pin",
      // Something the thread lists without a time is dated by its pin.
      thing: { ...thing, at: thing.at || new Date().toISOString() },
      pinnedIn,
    });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not pin it",
        description: error instanceof Error ? error.message : "Reconnect and try again.",
      }),
    );
  };
  const unpin = async () => {
    if (pin === undefined) return;
    const result = await update(environmentId, { _tag: "unpin", pinId: pin.pinId });
    if (result._tag === "Failure") return;
    toastManager.add({
      type: "info",
      title: `Unpinned “${thing.title}”`,
      actionProps: { children: "Undo", onClick: () => void pinTo(pin.pinnedIn) },
    });
  };
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`${said}: ${thing.title}`}
                  className="relative z-1 shrink-0"
                />
              }
            />
          }
        >
          <PinIcon className={pin ? "fill-current" : undefined} />
        </TooltipTrigger>
        <TooltipPopup>{said}</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>Keep at the top</MenuGroupLabel>
          <MenuRadioGroup
            value={pin === undefined ? "" : pin.pinnedIn === null ? EVERYWHERE : HERE}
            onValueChange={(value) => void pinTo(value === EVERYWHERE ? null : threadRef.threadId)}
          >
            {canPinHere && (
              <MenuRadioItem value={HERE} closeOnClick>
                <CheckedLabel>In this thread</CheckedLabel>
              </MenuRadioItem>
            )}
            <MenuRadioItem value={EVERYWHERE} closeOnClick>
              <CheckedLabel>Everywhere</CheckedLabel>
            </MenuRadioItem>
          </MenuRadioGroup>
        </MenuGroup>
        {pin && (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => void unpin()}>Unpin</MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

const GONE = { thread: "Thread deleted", thing: "Document is gone" } as const;

const KEPT = "It stays here until you unpin it.";

/** What this device may do with files there; `unknown` until the computer has said. */
const useFileRights = (environmentId: EnvironmentId) =>
  useAtomValue(environmentSession.sessionStateAtom(environmentId), (session) =>
    sessionHasScope(session, AuthFilesystemReadScope)
      ? "granted"
      : sessionDeniesScope(session, AuthFilesystemReadScope)
        ? "refused"
        : "unknown",
  );

/** Why a pin cannot be opened now, in a few words and in full; null while it can or nobody knows. */
function useMissing({ environmentId, pin, away }: ShownPin) {
  const { target, threadId } = pin;
  const path =
    away === null && pin.gone === undefined && (pin.kind === "file" || pin.kind === "picture")
      ? target
      : undefined;
  const isOnDisk = path !== undefined && !/^https?:/i.test(path);
  const rights = useFileRights(environmentId);
  // The thread's project says where the file is, and can load after the pins.
  const hasProjects = useAtomValue(environmentProjects.projectsAtom, (projects) =>
    projects.some((project) => project.environmentId === environmentId),
  );
  const isConnected = Option.isSome(usePreparedConnection(environmentId));
  const canAsk = isOnDisk && isConnected && rights === "granted" && hasProjects;
  const [found, setFound] = useState<ThreadFileProblem | null>(null);
  // An answer from before the computer went away says nothing about now.
  if (!canAsk && found !== null) setFound(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- asks the file's computer whether it is still there, once it can be asked and again when it is back
  useEffect(() => {
    if (!canAsk || path === undefined) return;
    const asked = { current: true };
    void threadFileUnavailable({
      source: scopeThreadRef(environmentId, threadId),
      path,
      range: undefined,
    }).then(
      (problem) => {
        if (asked.current) setFound(problem);
      },
      () => {},
    );
    return () => {
      asked.current = false;
    };
  }, [canAsk, environmentId, threadId, path]);
  if (away !== null) return { short: away.short, full: `${away.full}. ${KEPT}` };
  if (pin.gone !== undefined) return { short: GONE[pin.gone], full: `${GONE[pin.gone]}. ${KEPT}` };
  const problem = isOnDisk && rights === "refused" ? FILES_REFUSED : found;
  if (problem === null || problem.kind === "unknown") return null;
  return {
    short: problem.kind === "gone" ? "File is gone" : "Can't be opened",
    full: problem.reason,
  };
}

export function PinnedThings({
  pins,
  threadRef,
  saysWhere,
  every,
  onEvery,
  listRef,
  onView,
  onOpenArtifact,
}: {
  readonly pins: ReadonlyArray<ShownPin>;
  readonly threadRef: ScopedThreadRef;
  /** While both sorts are listed, a globe marks those that are everywhere. */
  readonly saysWhere: boolean;
  /** Whether all are shown, which a document opened over the list must not undo. */
  readonly every: boolean;
  readonly onEvery: (every: boolean) => void;
  readonly listRef: (list: HTMLUListElement | null) => void;
  readonly onView: (viewed: LibraryViewed) => void;
  readonly onOpenArtifact: (pin: ShownPin) => void;
}) {
  // A line that says there is one more takes the room of that one.
  const isLong = pins.length > PINS_AT_FIRST + 1;
  return (
    <section aria-label="Pinned" className="mx-auto w-full max-w-4xl shrink-0 border-b px-1 py-1">
      <h3 className="flex h-6 items-center px-2 text-xs font-medium text-muted-foreground">
        Pinned
      </h3>
      <ul ref={listRef} className={every ? "max-h-[40vh] overflow-y-auto" : undefined}>
        {(every || !isLong ? pins : pins.slice(0, PINS_AT_FIRST)).map((shown) => (
          <PinnedRow
            key={`${shown.environmentId} ${shown.pin.pinId}`}
            shown={shown}
            threadRef={threadRef}
            saysWhere={saysWhere}
            onView={onView}
            onOpenArtifact={() => onOpenArtifact(shown)}
          />
        ))}
      </ul>
      {isLong && (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={every}
          onClick={() => onEvery(!every)}
        >
          {every ? "Show fewer" : `Show all ${pins.length}`}
        </Button>
      )}
    </section>
  );
}

function PinnedRow({
  shown,
  threadRef,
  saysWhere,
  onView,
  onOpenArtifact,
}: {
  readonly shown: ShownPin;
  readonly threadRef: ScopedThreadRef;
  readonly saysWhere: boolean;
  readonly onView: (viewed: LibraryViewed) => void;
  readonly onOpenArtifact: () => void;
}) {
  const { environmentId, pin, away } = shown;
  const missing = useMissing(shown);
  const entry = entryOfPin(shown);
  const kind = pinKind(pin);
  const source = scopeThreadRef(environmentId, pin.threadId);
  const environment = /^xwing-environment:(.+)$/.exec(pin.target ?? "")?.[1];
  const questions = pin.unansweredQuestions ?? 0;
  const { key, title, at, threadId, messageId, artifactId, attachmentId, target, range } = pin;
  return (
    <li className="group/row relative flex h-8 min-w-0 items-center gap-2 rounded-md px-2 hover:bg-muted/50">
      <ThingIcon kind={kind} entry={entry} small />
      <div className="min-w-0 flex-1">
        {missing ? (
          <span className="block truncate text-sm text-muted-foreground">{title}</span>
        ) : (
          <ThingTitle
            id={`pin:${pin.pinId}`}
            title={title}
            kind={kind}
            entry={entry}
            threadRef={threadRef}
            opens={
              kind === "thread"
                ? source
                : environment === undefined
                  ? undefined
                  : () =>
                      useThreadContextSidebarStore.getState().show("work-map", {
                        thread: source,
                        environmentId: environment,
                        section: "work-map:map",
                      })
            }
            onView={onView}
            onOpenArtifact={onOpenArtifact}
          />
        )}
      </div>
      {questions > 0 && (
        <Badge size="sm" variant="warning">
          {questions}
          <span className="sr-only">
            {questions === 1 ? " question to answer" : " questions to answer"}
          </span>
        </Badge>
      )}
      {missing ? (
        <Tooltip>
          <TooltipTrigger
            render={<span className="relative z-1 shrink-0 text-2xs text-muted-foreground" />}
          >
            {missing.short}
          </TooltipTrigger>
          <TooltipPopup className="max-w-80">{missing.full}</TooltipPopup>
        </Tooltip>
      ) : saysWhere && pin.pinnedIn === null ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                role="img"
                aria-label="Pinned everywhere"
                className="relative z-1 flex shrink-0 text-muted-foreground"
              />
            }
          >
            <GlobeIcon className="size-3.5" />
          </TooltipTrigger>
          <TooltipPopup>Pinned everywhere</TooltipPopup>
        </Tooltip>
      ) : null}
      {away === null && (
        <PinButton
          thing={{
            key,
            kind: pin.kind,
            title,
            at,
            threadId,
            messageId,
            artifactId,
            attachmentId,
            target,
            range,
          }}
          environmentId={environmentId}
          pin={pin}
          threadRef={threadRef}
        />
      )}
    </li>
  );
}
