import { isShownIn, type ProfileView } from "../../profiles/profiles.logic";
import {
  composerDraftHasUserContent,
  DraftId,
  type ComposerThreadDraftState,
  type DraftSessionState,
} from "../../composerDraftStore";

export interface SidebarDraftRowData {
  readonly draftId: DraftId;
  readonly session: DraftSessionState;
  readonly composer: ComposerThreadDraftState | null;
}

/** The open draft's row as captured when it became the route; it does not repaint while typing. */
export interface FrozenRouteDraftRow {
  readonly routeDraftId: string | null;
  readonly row: SidebarDraftRowData | null;
}

export function captureRouteDraftRow(
  routeDraftId: string | null,
  sessions: Readonly<Record<string, DraftSessionState>>,
  composers: Readonly<Record<string, ComposerThreadDraftState | undefined>>,
): FrozenRouteDraftRow {
  const session = routeDraftId === null ? undefined : sessions[routeDraftId];
  if (routeDraftId === null || !session || session.promotedTo != null) {
    return { routeDraftId, row: null };
  }
  return {
    routeDraftId,
    row: {
      draftId: DraftId.make(routeDraftId),
      session,
      composer: composers[routeDraftId] ?? null,
    },
  };
}

export function needsRouteDraftCapture(
  frozen: FrozenRouteDraftRow,
  routeDraftId: string | null,
  sessions: Readonly<Record<string, DraftSessionState>>,
): boolean {
  if (frozen.routeDraftId !== routeDraftId) return true;
  const session = routeDraftId === null ? undefined : sessions[routeDraftId];
  if (session === undefined || session.promotedTo != null) return false;
  // The session lands after the route, or moves to another project; typing leaves it alone.
  return frozen.row === null || frozen.row.session !== session;
}

/**
 * Whether a draft is the open profile's and passes the sidebar's project and computer filters. The open draft always passes
 * the computer filter, as the open thread does.
 */
export function isSidebarDraftInScope(input: {
  readonly session: Pick<DraftSessionState, "environmentId" | "projectId" | "homeProfileId">;
  readonly isOpen: boolean;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly environmentScope: ReadonlySet<string> | null;
  readonly inProfile: ProfileView;
}): boolean {
  const { session } = input;
  const { open, profiles } = input.inProfile;
  if (open !== null && !isShownIn(session, open, profiles)) return false;
  if (
    input.scopedProjectKeys !== null &&
    !input.scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)
  ) {
    return false;
  }
  return (
    input.isOpen ||
    input.environmentScope === null ||
    input.environmentScope.has(session.environmentId)
  );
}

/**
 * The open draft is listed from the moment it opens, even empty, unless the app opened it by itself
 * and nothing is in it (`unaskedDraftId`). Any other draft is listed only once
 * it holds composer content or a terminal the user worked in, so leaving an untouched draft drops its row.
 */
export function selectSidebarDraftRows(input: {
  readonly sessions: Readonly<Record<string, DraftSessionState>>;
  readonly composers: Readonly<Record<string, ComposerThreadDraftState | undefined>>;
  readonly routeDraftId: string | null;
  readonly unaskedDraftId: string | null;
  readonly frozen: FrozenRouteDraftRow;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly environmentScope: ReadonlySet<string> | null;
  readonly inProfile: ProfileView;
}): SidebarDraftRowData[] {
  const rows: SidebarDraftRowData[] = [];
  for (const [draftKey, session] of Object.entries(input.sessions)) {
    if (session.promotedTo != null || draftKey === input.unaskedDraftId) continue;
    if (
      !isSidebarDraftInScope({
        session,
        isOpen: draftKey === input.routeDraftId,
        scopedProjectKeys: input.scopedProjectKeys,
        environmentScope: input.environmentScope,
        inProfile: input.inProfile,
      })
    ) {
      continue;
    }
    if (draftKey === input.routeDraftId) {
      if (input.frozen.routeDraftId === draftKey && input.frozen.row !== null) {
        rows.push(input.frozen.row);
      }
      continue;
    }
    const composer = input.composers[draftKey] ?? null;
    if (!session.terminalUsed && !composerDraftHasUserContent(composer)) continue;
    rows.push({ draftId: DraftId.make(draftKey), session, composer });
  }
  rows.sort((left, right) => right.session.createdAt.localeCompare(left.session.createdAt));
  return rows;
}
