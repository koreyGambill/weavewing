import type { MenuAction } from "@react-native-menu/menu";
import { useNavigation } from "@react-navigation/native";
import {
  ThreadMarksError,
  type ScopedThreadRef,
  type ThreadArtifactMetadata,
  type ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, View, type TextInputInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../../components/RelativeTime";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { ControlPill } from "../../../components/ui/ControlPill";
import * as Dialog from "../../../components/ui/Dialog";
import { Menu } from "../../../components/ui/Menu";
import { SearchField } from "../../../components/ui/SearchField";
import { Sheet } from "../../../components/ui/Sheet";
import { copyTextWithHaptic } from "../../../lib/copyTextWithHaptic";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { useThreadChecklistRead } from "../../../state/thread-checklist";
import { useThreadArtifactList, useThreadLinkMarks } from "../../../state/thread-index";
import { createInboxDismissal } from "../../inbox/inboxDismissal";
import { ThreadHostRouteFocus } from "../thread-host-route-focus";
import { useOpenLinkedThread } from "../useOpenLinkedThread";
import { AnswerArtifact } from "../waiting/AnswerArtifact";
import { answerArtifactView, type AnswerArtifactView } from "../waiting/answerArtifact.logic";
import {
  ALL_LINKS,
  linkDetailsCopyText,
  linksCopyText,
  threadLinkIndex,
  ticketReadView,
  ticketTitleCopyText,
  visibleArtifacts,
  type LinkChoice,
  type LinkOrder,
  type ThreadLinkRow,
  type TicketRow,
} from "./threadIndex.logic";

export type ThreadIndexView = "artifacts" | "links";

// Service choices carry a prefix so a service named like a sentinel stays its own choice.
const ALL_SERVICES = "all-services";
const TICKETS = "tickets";
const serviceChoiceId = (service: string) => `service:${service}`;
const CHOICE_TITLES = { all: "All services", tickets: "Tickets" } as const;
const ORDER_TITLES: Record<LinkOrder, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
};
const isThreadMarksError = Schema.is(ThreadMarksError);

/**
 * A read-only index of one thread's artifacts or links. Opening an artifact shows its latest
 * version in place; a link to another thread closes the sheet and opens that thread.
 */
export function ThreadIndexSheet(props: {
  readonly view: ThreadIndexView;
  readonly threadRef: ScopedThreadRef;
  /** Resolves relative file links in Markdown artifacts. */
  readonly workspaceRoot: string | null;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const routeFocus = use(ThreadHostRouteFocus) ?? navigation;
  const openLinkedThread = useOpenLinkedThread();
  const [artifactId, setArtifactId] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const pendingLink = useRef<{ target: ScopedThreadRef; cancelled: boolean } | null>(null);
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- native blur can supersede a pending dismissal
  useEffect(() => {
    const cancelLink = () => {
      if (pendingLink.current) pendingLink.current.cancelled = true;
    };
    const unsubscribe = routeFocus.addListener("blur", cancelLink);
    return () => {
      unsubscribe();
      cancelLink();
      dismissal.dispose();
    };
  }, [dismissal, routeFocus]);
  const finish = () => {
    const link = pendingLink.current;
    props.onClose();
    if (link && !link.cancelled && routeFocus.isFocused()) openLinkedThread(link.target);
  };
  const openThread = (threadId: ThreadId) => {
    if (pendingLink.current || !routeFocus.isFocused()) return;
    pendingLink.current = {
      target: { environmentId: props.threadRef.environmentId, threadId },
      cancelled: false,
    };
    setOpen(false);
    dismissal.arm(finish);
  };
  const closeArtifact = () => setArtifactId(null);
  const hidden = artifactId !== null;
  const contentStyle = {
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: Math.max(20, insets.bottom),
  };

  return (
    <Sheet
      title={hidden ? "Artifact" : props.view === "artifacts" ? "Artifacts" : "Links"}
      open={open}
      onClose={() => dismissal.complete(finish)}
      {...(hidden ? { onBack: closeArtifact } : {})}
    >
      {/* Hidden, not unmounted, so the list keeps its read and filter behind an open artifact. */}
      <ScrollView
        style={hidden ? { display: "none" } : undefined}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={contentStyle}
      >
        {props.view === "artifacts" ? (
          <ArtifactList threadRef={props.threadRef} onOpen={setArtifactId} />
        ) : (
          <LinkList threadRef={props.threadRef} onOpenThread={openThread} />
        )}
      </ScrollView>
      {artifactId === null ? null : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={contentStyle}
        >
          {Platform.OS === "android" ? null : <BackToList onPress={closeArtifact} />}
          <AnswerArtifact
            threadRef={props.threadRef}
            artifactId={artifactId}
            workspaceRoot={props.workspaceRoot}
          />
        </ScrollView>
      )}
    </Sheet>
  );
}

function ArtifactList(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: (artifactId: string) => void;
}) {
  const read = useThreadArtifactList(props.threadRef);
  const view = answerArtifactView(read);
  const [filter, setFilter] = useState("");
  if (view.kind !== "ready") return <ReadState state={view} noun="artifacts" read={read} />;
  const artifacts = visibleArtifacts(view.version, filter);
  return (
    <>
      <Toolbar
        noun="artifacts"
        filter={view.version.length > 0 ? filter : null}
        onFilter={setFilter}
        onRefresh={read.refresh}
        refreshing={read.isPending}
      />
      {artifacts.map((artifact) => (
        <ArtifactRow key={artifact.id} artifact={artifact} onOpen={props.onOpen} />
      ))}
      {artifacts.length > 0 ? null : (
        <Note
          text={
            view.version.length > 0
              ? "No artifacts match."
              : "Documents agents publish for this thread appear here."
          }
        />
      )}
    </>
  );
}

function ArtifactRow(props: {
  readonly artifact: typeof ThreadArtifactMetadata.Type;
  readonly onOpen: (artifactId: string) => void;
}) {
  const { artifact } = props;
  const actions: MenuAction[] = [
    { id: "open", title: "Open", image: "doc.text" },
    { id: "copy-title", title: "Copy title", image: "doc.on.doc" },
    { id: "copy-id", title: "Copy ID", image: "doc.on.doc" },
  ];
  return (
    <Row
      menuTitle={artifact.title}
      actions={actions}
      onAction={(id) => {
        if (id === "open") props.onOpen(artifact.id);
        else if (id === "copy-title") copyTextWithHaptic(artifact.title, { target: "title" });
        else if (id === "copy-id") copyTextWithHaptic(artifact.id, { target: "artifact ID" });
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open artifact ${artifact.title}`}
        onPress={() => props.onOpen(artifact.id)}
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-2 active:opacity-60"
      >
        <Text className="font-t3-medium text-sm text-foreground">{artifact.title}</Text>
        <Text className="font-sans text-xs text-foreground-muted">
          v{artifact.version} · {artifact.format === "html" ? "HTML" : "Markdown"} ·{" "}
          <RelativeTime timestamp={artifact.createdAt} />
          {artifact.unansweredQuestions > 0 ? (
            <Text className="text-warning-foreground">
              {" "}
              · {artifact.unansweredQuestions} unanswered
            </Text>
          ) : null}
        </Text>
      </Pressable>
    </Row>
  );
}

function LinkList(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const read = useThreadLinkMarks(props.threadRef);
  const ticketRead = useThreadChecklistRead(props.threadRef);
  const marksView = answerArtifactView(read);
  // The marks RPC identifies deleted threads with a specific message within its error tag.
  const view =
    marksView.kind === "failed" &&
    isThreadMarksError(read.failure) &&
    read.failure.message === "This thread was deleted."
      ? ({ kind: "missing" } as const)
      : marksView;
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState<LinkChoice>(ALL_LINKS);
  const [order, setOrder] = useState<LinkOrder>("newest");
  const refresh = () => {
    read.refresh();
    ticketRead.refresh();
  };
  const isPending = read.isPending || ticketRead.isPending;
  const linkStatus =
    view.kind === "ready" ? null : (
      <ReadState state={view} noun="links" read={{ refresh, isPending }} />
    );
  const ticketView = ticketReadView(ticketRead);
  if (
    view.kind === "denied" ||
    view.kind === "missing" ||
    (linkStatus && ticketView.tickets.length === 0)
  ) {
    return linkStatus;
  }
  const marks = view.kind === "ready" ? view.version : [];
  const {
    rows: links,
    tickets,
    services,
    choice,
  } = threadLinkIndex(marks, ticketView.tickets, { filter, choice: chosen, order });
  // A refresh dropped the chosen service or every ticket; forget it so its return hides nothing.
  if (
    choice.kind === "all" &&
    (chosen.kind === "tickets" || (chosen.kind === "service" && view.kind === "ready"))
  ) {
    setChosen(ALL_LINKS);
  }
  const total = marks.length + ticketView.tickets.length;
  const shown = links.length + tickets.length;
  const filtered = filter.trim() !== "" || choice.kind !== "all";
  const choiceTitle = choice.kind === "service" ? choice.service : CHOICE_TITLES[choice.kind];
  const choose = (id: string) => {
    if (id === ALL_SERVICES) setChosen(ALL_LINKS);
    else if (id === TICKETS) setChosen({ kind: "tickets" });
    else {
      const next = services.find((name) => serviceChoiceId(name) === id);
      if (next !== undefined) setChosen({ kind: "service", service: next });
    }
  };
  const captions = links.length > 0 && tickets.length > 0;
  return (
    <>
      <Toolbar
        noun="links"
        filter={total > 0 ? filter : null}
        onFilter={setFilter}
        onRefresh={linkStatus === null ? refresh : undefined}
        refreshing={isPending}
        pickers={
          total > 0 ? (
            <>
              <Menu
                accessible
                accessibilityRole="button"
                accessibilityLabel={`Service, ${choiceTitle}`}
                title="Service"
                actions={[
                  {
                    id: ALL_SERVICES,
                    title: CHOICE_TITLES.all,
                    ...(choice.kind === "all" ? { state: "on" as const } : {}),
                  },
                  ...(ticketView.tickets.length > 0
                    ? [
                        {
                          id: TICKETS,
                          title: CHOICE_TITLES.tickets,
                          ...(choice.kind === "tickets" ? { state: "on" as const } : {}),
                        },
                      ]
                    : []),
                  ...services.map((name) => ({
                    id: serviceChoiceId(name),
                    title: name,
                    ...(choice.kind === "service" && name === choice.service
                      ? { state: "on" as const }
                      : {}),
                  })),
                ]}
                onPressAction={({ nativeEvent }) => choose(nativeEvent.event)}
              >
                <ControlPill variant="pill" icon="line.3.horizontal.decrease" label={choiceTitle} />
              </Menu>
              {marks.length > 0 && choice.kind !== "tickets" ? (
                <Menu
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={`Sort, ${ORDER_TITLES[order]}`}
                  title="Sort"
                  actions={(["newest", "oldest"] as const).map((id) => ({
                    id,
                    title: ORDER_TITLES[id],
                    ...(id === order ? { state: "on" as const } : {}),
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    const next = nativeEvent.event;
                    if (next === "newest" || next === "oldest") setOrder(next);
                  }}
                >
                  <ControlPill
                    variant="pill"
                    icon={order === "newest" ? "arrow.down" : "arrow.up"}
                    label={ORDER_TITLES[order]}
                  />
                </Menu>
              ) : null}
            </>
          ) : null
        }
      >
        {shown > 0 ? (
          <Button
            label={filtered ? "Copy shown" : "Copy all"}
            icon="doc.on.doc"
            size="compact"
            onPress={() => copyTextWithHaptic(linksCopyText(links, tickets), { target: "links" })}
          />
        ) : null}
      </Toolbar>
      {linkStatus}
      {ticketView.failure === null ? null : (
        <Note text={`Could not load checklist tickets. ${ticketView.failure}`} />
      )}
      {captions ? <Caption text="Tickets" /> : null}
      {tickets.map((ticket) => (
        <TicketLinkRow key={`ticket:${ticket.id}`} ticket={ticket} />
      ))}
      {captions ? <Caption text="Links" /> : null}
      {links.map((link) => (
        <LinkRow key={link.url} link={link} onOpenThread={props.onOpenThread} />
      ))}
      {shown > 0 ? null : (
        <Note
          text={
            total > 0
              ? "No links match."
              : "Links from the conversation and tickets on the checklist appear here. Pull requests are under Pull requests."
          }
        />
      )}
    </>
  );
}

function TicketLinkRow(props: { readonly ticket: TicketRow }) {
  const { ticket } = props;
  const actionLabel = ticket.canOpen ? "Open ticket" : "Copy ticket";
  const details = ticket.title ?? "Details unavailable";
  const copyId = () => copyTextWithHaptic(ticket.id, { target: "ticket ID" });
  const titleText = ticketTitleCopyText(ticket);
  const open = async () => {
    if (ticket.url === null || !ticket.canOpen) copyId();
    else if (!(await tryOpenExternalUrl(ticket.url, "markdown-link")))
      Dialog.alert("Couldn't open this ticket", "Copy its link and open it elsewhere.");
  };
  const actions: MenuAction[] = [
    ...(ticket.canOpen ? [{ id: "open", title: "Open ticket", image: "arrow.up.right" }] : []),
    { id: "copy-id", title: "Copy ticket ID", image: "doc.on.doc" },
    ...(ticket.url === null ? [] : [{ id: "copy-link", title: "Copy link", image: "doc.on.doc" }]),
    ...(titleText === null
      ? []
      : [{ id: "copy-title", title: "Copy ID and title", image: "doc.on.doc" }]),
  ];
  return (
    <Row
      menuTitle={ticket.id}
      actions={actions}
      onAction={(id) => {
        if (id === "open") void open();
        else if (id === "copy-id") copyId();
        else if (id === "copy-link" && ticket.url !== null)
          copyTextWithHaptic(ticket.url, { target: "link" });
        else if (id === "copy-title" && titleText !== null)
          copyTextWithHaptic(titleText, { target: "ticket" });
      }}
    >
      <Pressable
        accessibilityRole={ticket.canOpen ? "link" : "button"}
        accessibilityLabel={[`${actionLabel} ${ticket.id}`, ticket.state, details]
          .filter(Boolean)
          .join(", ")}
        onPress={() => void open()}
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-2 active:opacity-60"
      >
        <Text
          className={
            ticket.canOpen
              ? "font-t3-medium text-sm text-primary-text"
              : "font-t3-medium text-sm text-foreground"
          }
        >
          {ticket.id}
          {ticket.state === null ? null : (
            <Text className="font-sans text-xs text-foreground-muted"> · {ticket.state}</Text>
          )}
        </Text>
        <Text
          selectable
          className={
            ticket.title === null
              ? "font-sans text-xs text-foreground-muted"
              : "font-sans text-xs text-foreground-secondary"
          }
        >
          {details}
          {ticket.canOpen ? "" : " · Tap to copy"}
        </Text>
      </Pressable>
    </Row>
  );
}

function Caption(props: { readonly text: string }) {
  return (
    <Text
      accessibilityRole="header"
      className="px-1 pt-2 font-t3-medium text-xs text-foreground-muted"
    >
      {props.text}
    </Text>
  );
}

function LinkRow(props: {
  readonly link: ThreadLinkRow;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const { link } = props;
  const copy = () => copyTextWithHaptic(link.url, { target: "link" });
  const open = async () => {
    if (link.target.kind === "thread") props.onOpenThread(link.target.threadId);
    else if (link.target.kind === "copy") copy();
    else if (!(await tryOpenExternalUrl(link.url, "markdown-link")))
      Dialog.alert("Couldn't open this link", "Copy it and open it elsewhere.");
  };
  const actions: MenuAction[] = [
    ...(link.target.kind === "copy"
      ? []
      : [
          {
            id: "open",
            title: link.target.kind === "thread" ? "Open thread" : "Open link",
            image: "arrow.up.right",
          },
        ]),
    { id: "copy", title: "Copy link", image: "doc.on.doc" },
    { id: "copy-details", title: "Copy with details", image: "doc.on.doc" },
    ...(link.description
      ? [{ id: "copy-description", title: "Copy description", image: "doc.on.doc" }]
      : []),
  ];
  return (
    <Row
      menuTitle={link.label}
      actions={actions}
      onAction={(id) => {
        if (id === "open") void open();
        else if (id === "copy") copy();
        else if (id === "copy-details")
          copyTextWithHaptic(linkDetailsCopyText(link), { target: "link details" });
        else if (id === "copy-description")
          copyTextWithHaptic(link.description, { target: "description" });
      }}
    >
      <Pressable
        accessibilityRole={link.target.kind === "copy" ? "button" : "link"}
        accessibilityLabel={
          link.target.kind === "copy" ? `Copy ${link.label}` : `Open ${link.label}`
        }
        onPress={() => void open()}
        className="min-h-11 min-w-0 flex-1 justify-center gap-0.5 py-2 active:opacity-60"
      >
        <Text
          numberOfLines={2}
          className={
            link.target.kind === "copy"
              ? "font-sans text-sm text-foreground"
              : "font-sans text-sm text-primary-text"
          }
        >
          {link.label}
        </Text>
        <Text className="font-sans text-xs text-foreground-muted">
          {link.service} · <RelativeTime timestamp={link.timestamp} />
          {link.target.kind === "copy" ? " · Tap to copy" : ""}
        </Text>
        {link.description ? (
          <Text selectable className="font-sans text-xs text-foreground-secondary">
            {link.description}
          </Text>
        ) : null}
      </Pressable>
    </Row>
  );
}

function Row(props: {
  readonly menuTitle: string;
  readonly actions: MenuAction[];
  readonly onAction: (id: string) => void;
  readonly children: ReactNode;
}) {
  return (
    <View className="flex-row items-center gap-2 border-b border-border-subtle">
      {props.children}
      <Menu
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${props.menuTitle} actions`}
        title={props.menuTitle}
        actions={props.actions}
        onPressAction={({ nativeEvent }) => props.onAction(nativeEvent.event)}
      >
        <ControlPill icon="ellipsis" accessibilityLabel={`${props.menuTitle} actions`} />
      </Menu>
    </View>
  );
}

function Toolbar(props: {
  readonly noun: string;
  /** Null hides the filter, such as while there is nothing to filter. */
  readonly filter: string | null;
  readonly onFilter: (filter: string) => void;
  readonly onRefresh?: (() => void) | undefined;
  readonly refreshing: boolean;
  /** Native menus that narrow or reorder the list, on their own row. */
  readonly pickers?: ReactNode;
  readonly children?: ReactNode;
}) {
  const inputRef = useRef<TextInputInstance>(null);
  return (
    <View className="gap-2">
      {props.filter === null ? null : (
        <SearchField
          inputRef={inputRef}
          accessibilityLabel={`Filter ${props.noun}`}
          clearAccessibilityLabel={`Clear ${props.noun} filter`}
          placeholder={`Filter ${props.noun}`}
          value={props.filter}
          onChangeText={props.onFilter}
        />
      )}
      {props.pickers ? <View className="flex-row flex-wrap gap-2">{props.pickers}</View> : null}
      <View className="flex-row flex-wrap justify-end gap-2">
        {props.children}
        {props.onRefresh ? (
          <Button
            label="Refresh"
            icon="arrow.clockwise"
            size="compact"
            loading={props.refreshing}
            accessibilityLabel={`Refresh ${props.noun}`}
            onPress={props.onRefresh}
          />
        ) : null}
      </View>
    </View>
  );
}

function ReadState(props: {
  readonly state: Exclude<AnswerArtifactView<unknown>, { readonly kind: "ready" }>;
  readonly noun: string;
  readonly read: { readonly refresh: () => void; readonly isPending: boolean };
}) {
  switch (props.state.kind) {
    case "loading":
      return <Note text={`Loading ${props.noun}…`} />;
    case "denied":
      return <Note text="This device can no longer read this thread." />;
    case "older-server":
      return (
        <Note
          text={`This environment's server is too old to list ${props.noun} here. Update it, or open the thread on web or desktop.`}
        />
      );
    case "missing":
      return (
        <Note
          text="This thread is no longer on its server."
          onRetry={props.read.refresh}
          retrying={props.read.isPending}
        />
      );
    case "failed":
      return (
        <Note
          text={`Could not load ${props.noun}. ${props.state.message}`}
          onRetry={props.read.refresh}
          retrying={props.read.isPending}
          danger
        />
      );
  }
}

function Note(props: {
  readonly text: string;
  readonly onRetry?: () => void;
  readonly retrying?: boolean;
  readonly danger?: boolean;
}) {
  return (
    <View className="items-start gap-2 px-1 py-2">
      <Text
        selectable
        className={
          props.danger
            ? "font-sans text-sm text-danger-foreground"
            : "font-sans text-sm text-foreground-secondary"
        }
      >
        {props.text}
      </Text>
      {props.onRetry ? (
        <Button label="Try again" size="compact" onPress={props.onRetry} loading={props.retrying} />
      ) : null}
    </View>
  );
}

function BackToList(props: { readonly onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Back to artifacts"
      onPress={props.onPress}
      className="min-h-11 flex-row items-center gap-1.5 self-start rounded-xl px-2 active:bg-subtle"
    >
      <SymbolView name="chevron.left" size={13} tintColorClassName="accent-primary-text" />
      <Text className="font-t3-medium text-sm text-primary-text">All artifacts</Text>
    </Pressable>
  );
}
