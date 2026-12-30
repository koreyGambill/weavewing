import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@weave/client-runtime/state/runtime";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadLinkMetadata,
  type Profile,
  ProfileList,
  type ScopedThreadRef,
  WS_METHODS,
} from "@weave/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { create } from "zustand";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { serverEnvironment } from "../state/server";
import { firstProfile, homeOf, isShownIn } from "./profiles.logic";

const NO_PROFILES: ReadonlyArray<Profile> = [];

const LIST_KEY = "weave:profiles:v1";
const listJson = Schema.fromJsonString(ProfileList);
const decodeList = Schema.decodeUnknownOption(listJson);
const encodeList = Schema.encodeSync(listJson);
const rememberedList = () =>
  Option.getOrElse(decodeList(localStorage.getItem(LIST_KEY)), () => NO_PROFILES);

export function rememberProfiles(profiles: ReadonlyArray<Profile>) {
  if (profiles.length > 0) localStorage.setItem(LIST_KEY, encodeList(profiles));
  else localStorage.removeItem(LIST_KEY);
}

const profilesSubscription = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "profiles:subscribe",
  tag: WS_METHODS.profilesSubscribe,
});

/**
 * The profiles of the primary computer, or none while there is only one. Until its server answers,
 * these are the last known ones, so the list never shows another profile's threads for a moment.
 */
export const profilesAtom = Atom.make((get): ReadonlyArray<Profile> => {
  const before = Option.getOrElse(get.self<ReadonlyArray<Profile>>(), rememberedList);
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return before;
  const config = get(serverEnvironment.configValueAtom(environmentId));
  if (config == null) return before;
  if (config.environment.capabilities.profiles !== true) return NO_PROFILES;
  const answer = get(profilesSubscription({ environmentId, input: {} }));
  const list = AsyncResult.getOrElse(answer, () => null);
  if (list === null) return before;
  return list.length < 2 ? NO_PROFILES : list;
}).pipe(Atom.withLabel("web-profiles"));

/** A thread, or one being written. */
const Place = Schema.Union([
  Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }),
  Schema.Struct({ draftId: Schema.String }),
]);
/** The profile open in this window, and what was last open in each. */
const WindowProfiles = Schema.Struct({
  open: Schema.NullOr(Schema.String),
  last: Schema.Record(Schema.String, Place),
});
type WindowProfiles = typeof WindowProfiles.Type;

const WINDOW_KEY = "weave:open-profile:v1";
export type ProfilePlace = ScopedThreadRef | { readonly draftId: DraftId };
const windowJson = Schema.fromJsonString(WindowProfiles);
const decodeWindow = Schema.decodeUnknownOption(windowJson);
const encodeWindow = Schema.encodeSync(windowJson);

/** A reload keeps the window's own; a new window starts as the one last used, which opened it. */
const readWindow = (): WindowProfiles => {
  const none: WindowProfiles = { open: null, last: {} };
  if (typeof window === "undefined") return none;
  return Option.getOrElse(
    Option.orElse(decodeWindow(sessionStorage.getItem(WINDOW_KEY)), () =>
      decodeWindow(localStorage.getItem(WINDOW_KEY)),
    ),
    () => none,
  );
};

const useWindowProfiles = create<WindowProfiles>(readWindow);

/** Hands this window's profile to the next one that opens. */
export function rememberWindowProfile() {
  const state = encodeWindow(useWindowProfiles.getState());
  sessionStorage.setItem(WINDOW_KEY, state);
  localStorage.setItem(WINDOW_KEY, state);
}

const resolveOpen = (profiles: ReadonlyArray<Profile>, open: string | null) =>
  profiles.find(({ id }) => id === open) ?? firstProfile(profiles) ?? null;

/** The user's profiles and the open one, which is null while there is only one. */
export function useProfiles() {
  const profiles = useAtomValue(profilesAtom);
  const open = useWindowProfiles((state) => state.open);
  return { profiles, open: resolveOpen(profiles, open) };
}

export function readProfiles() {
  const profiles = appAtomRegistry.get(profilesAtom);
  return { profiles, open: resolveOpen(profiles, useWindowProfiles.getState().open) };
}

export const readLastPlace = (profile: Profile) =>
  useWindowProfiles.getState().last[profile.id] as ProfilePlace | undefined;

/** Opens a profile in this window, and keeps what was open in the one it leaves. */
export function openProfile(profile: Profile, leaving: ProfilePlace | null) {
  const { open } = readProfiles();
  useWindowProfiles.setState(({ last }) => ({
    open: profile.id,
    last:
      open === null || leaving === null || livesElsewhere(leaving)
        ? last
        : { ...last, [open.id]: leaving },
  }));
  rememberWindowProfile();
}

const threadHomesRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "profiles:thread-homes-read",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata,
});
/** What the server said of threads that the app holds nothing of, such as archived ones. */
const looked = new Map<string, OrchestrationV2ThreadLinkMetadata>();
const LOOKUP_WAIT_MS = 2_000;

/** Finds out where a thread lives that the app has not loaded. Does nothing for one it knows. */
export async function learnHome(ref: ScopedThreadRef) {
  if (readProfiles().open === null || readThreadShell(ref) !== null) return;
  const answer = await Promise.race([
    runAtomCommand(appAtomRegistry, threadHomesRead, {
      environmentId: ref.environmentId,
      input: { threadIds: [ref.threadId] },
    }),
    // An unreachable computer must not hold the user; the thread's own page says what is wrong.
    new Promise<null>((resolve) => setTimeout(resolve, LOOKUP_WAIT_MS, null)),
  ]);
  const found = answer?._tag === "Success" ? answer.value[ref.threadId] : undefined;
  if (found !== undefined) looked.set(scopedThreadKey(ref), found);
}

/** What says where a thread or draft belongs, or null for one that nobody knows. */
export const readPlace = (place: ProfilePlace) =>
  "draftId" in place
    ? useComposerDraftStore.getState().getDraftSession(place.draftId)
    : (readThreadShell(place) ?? looked.get(scopedThreadKey(place)) ?? null);

/** The profile of what the open one does not list. Null when it does, or nobody knows. */
export function profileElsewhere(place: ProfilePlace): Profile | null {
  const { profiles, open } = readProfiles();
  if (open === null) return null;
  const thread = readPlace(place);
  if (thread === null || isShownIn(thread, open, profiles)) return null;
  return homeOf(thread, profiles) ?? null;
}
export const livesElsewhere = (place: ProfilePlace) => profileElsewhere(place) !== null;

/** For what the user starts: the open profile. The first one is never named. */
export function homeForNew(): { readonly homeProfileId?: Profile["id"] } {
  const { open } = readProfiles();
  return open === null || open.first ? {} : { homeProfileId: open.id };
}

interface Crossing {
  readonly thread: ScopedThreadRef | null;
  readonly title: string;
  readonly home: Profile | null;
  readonly asking: boolean;
  readonly answer: (go: boolean) => void;
}
export const useCrossing = create<Crossing>(() => ({
  thread: null,
  title: "",
  home: null,
  asking: false,
  answer: () => {},
}));

/** Keeps the thread while the dialog fades out. */
export function answerCrossing(go: boolean) {
  const { asking, answer } = useCrossing.getState();
  if (!asking) return;
  useCrossing.setState({ asking: false });
  answer(go);
}

/** Resolves once the user says whether to go to a thread of another profile. */
export function askToCross(thread: ScopedThreadRef) {
  const current = useCrossing.getState();
  if (
    current.asking &&
    current.thread &&
    scopedThreadKey(current.thread) !== scopedThreadKey(thread)
  )
    answerCrossing(false);
  const title = readThreadShell(thread)?.title ?? looked.get(scopedThreadKey(thread))?.title ?? "";
  return new Promise<boolean>((answer) =>
    useCrossing.setState({ thread, title, home: profileElsewhere(thread), asking: true, answer }),
  );
}
