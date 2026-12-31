import { executeAtomQuery, runAtomCommand } from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "~/lib/storage";
import { beginPreviewSessionClose, readThreadPreviewState } from "~/previewStateStore";
import {
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { deviceEnvironment } from "~/state/device";
import { previewEnvironment } from "~/state/preview";
import { environmentSession, sessionHasScope } from "~/state/session";
import { environmentShell } from "~/state/shell";

interface ClosingPage {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tabId: string;
  /** The server run that named the tab; the next one gives the same names to other pages. */
  readonly serverEpoch: string | null;
}

interface ClosingDevice {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly hostId: string;
  readonly deviceId: string;
  /** Tells the session from a later one on the same device; null when it was not known. */
  readonly openedAt: string | null;
}

interface DropdownCloses {
  readonly pages: ReadonlyArray<ClosingPage>;
  readonly devices: ReadonlyArray<ClosingDevice>;
}

const hasStrings = (value: unknown, keys: ReadonlyArray<string>, optional: string) => {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  const last = entry[optional];
  return (
    keys.every((key) => typeof entry[key] === "string") &&
    (last === null || typeof last === "string")
  );
};
const isClosingPage = (value: unknown): value is ClosingPage =>
  hasStrings(value, ["environmentId", "threadId", "tabId"], "serverEpoch");
const isClosingDevice = (value: unknown): value is ClosingDevice =>
  hasStrings(value, ["environmentId", "threadId", "hostId", "deviceId"], "openedAt");

/** Pages and devices of the drop-down whose tile is gone and whose server still has to let go. */
export const useDropdownCloses = create<DropdownCloses>()(
  persist((): DropdownCloses => ({ pages: [], devices: [] }), {
    name: "weave:dropdown-page-closes:v1",
    version: 1,
    storage: createJSONStorage(() => resolveStorage(globalThis.localStorage)),
    merge: (persisted, current) => {
      const { pages, devices } = (persisted ?? {}) as { pages?: unknown; devices?: unknown };
      return {
        pages: Array.isArray(pages) ? pages.filter(isClosingPage) : current.pages,
        devices: Array.isArray(devices) ? devices.filter(isClosingDevice) : current.devices,
      };
    },
  }),
);

export const isPageClosing = (
  pages: ReadonlyArray<ClosingPage>,
  { environmentId, threadId }: ScopedThreadRef,
  serverEpoch: string | null,
  tabId: string,
) =>
  pages.some(
    (page) =>
      page.environmentId === environmentId &&
      page.threadId === threadId &&
      page.tabId === tabId &&
      (page.serverEpoch === null || serverEpoch === null || page.serverEpoch === serverEpoch),
  );

const surfacesOf = ({ environmentId, threadId }: ScopedThreadRef) =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, {
    environmentId,
    threadId,
  }).surfaces;

/** Closes the page on its server; one that fails stays remembered for the next connection. */
async function closePage(page: ClosingPage) {
  const { environmentId, threadId, tabId, serverEpoch } = page;
  const listed = await executeAtomQuery(
    appAtomRegistry,
    previewEnvironment.list({ environmentId, input: { threadId } }),
    { refresh: true, reportFailure: false },
  );
  if (listed._tag !== "Success") return;
  // A restarted server lost the page and may have given its name to another one.
  const isSameRun = serverEpoch === null || listed.value.serverEpoch === serverEpoch;
  const isOpen = listed.value.sessions.some((session) => session.tabId === tabId);
  const isInTile = surfacesOf(page).some(
    (surface) => surface.kind === "preview" && surface.resourceId === tabId,
  );
  if (isSameRun && isOpen && !isInTile) {
    const closed = await runAtomCommand(
      appAtomRegistry,
      previewEnvironment.close,
      { environmentId, input: { threadId, tabId } },
      { reportFailure: false },
    );
    if (closed._tag !== "Success") return;
  }
  useDropdownCloses.setState(({ pages }) => ({ pages: pages.filter((entry) => entry !== page) }));
}

/** Ends the device's session on its server the same way, and leaves the device running. */
async function closeDevice(device: ClosingDevice) {
  const { environmentId, threadId, hostId, deviceId, openedAt } = device;
  const listed = await runAtomCommand(
    appAtomRegistry,
    deviceEnvironment.list,
    { environmentId, input: {} },
    { reportFailure: false },
  );
  if (listed._tag !== "Success") return;
  const session = listed.value.sessions.find(
    (entry) =>
      entry.threadId === threadId && entry.hostId === hostId && entry.deviceId === deviceId,
  );
  const isInTile = surfacesOf(device).some(
    (surface) =>
      surface.kind === "device" &&
      surface.target?.hostId === hostId &&
      surface.target.deviceId === deviceId,
  );
  if (session && (openedAt === null || session.openedAt === openedAt) && !isInTile) {
    const closed = await runAtomCommand(
      appAtomRegistry,
      deviceEnvironment.close,
      { environmentId, input: { threadId, hostId, deviceId } },
      { reportFailure: false },
    );
    if (closed._tag !== "Success") return;
  }
  useDropdownCloses.setState(({ devices }) => ({
    devices: devices.filter((entry) => entry !== device),
  }));
}

type Kind = keyof DropdownCloses;
const KINDS = ["pages", "devices"] as const satisfies ReadonlyArray<Kind>;
const SCOPES = {
  pages: AuthPreviewOperateScope,
  devices: AuthOrchestrationOperateScope,
} as const;

/** Whether the environment is connected and lets this client close things of this kind. */
const canCloseAtoms = Atom.family((kind: Kind) =>
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(environmentShell.stateValueAtom(environmentId)).status === "live" &&
        sessionHasScope(get(environmentSession.sessionStateAtom(environmentId)), SCOPES[kind]),
    ).pipe(Atom.withLabel(`dropdown-closes:${kind}:${environmentId}`)),
  ),
);

const closeIfPossible = (kind: Kind, environmentId: EnvironmentId) => {
  if (!appAtomRegistry.get(canCloseAtoms(kind)(environmentId))) return;
  const { pages, devices } = useDropdownCloses.getState();
  if (kind === "pages") {
    for (const page of pages) if (page.environmentId === environmentId) void closePage(page);
  } else {
    for (const device of devices)
      if (device.environmentId === environmentId) void closeDevice(device);
  }
};

/**
 * Closes a drop-down page whose tile is gone. It leaves the window at once, and its server closes it
 * now or, while that computer is away or refuses, when it is connected again.
 */
export function closeDropdownPage(ref: ScopedThreadRef, tabId: string) {
  const { serverEpoch } = readThreadPreviewState(ref);
  const page: ClosingPage = { ...ref, tabId, serverEpoch };
  const { pages } = useDropdownCloses.getState();
  if (!isPageClosing(pages, ref, serverEpoch, tabId))
    useDropdownCloses.setState({ pages: [...pages, page] });
  beginPreviewSessionClose(ref, tabId);
  closeIfPossible("pages", ref.environmentId);
}

const openedAtOf = (
  { environmentId, threadId }: ScopedThreadRef,
  hostId: string,
  deviceId: string,
) => {
  const state = AsyncResult.getOrElse(
    appAtomRegistry.get(deviceEnvironment.state({ environmentId, input: {} })),
    () => null,
  );
  return (
    state?.sessions.find(
      (session) =>
        session.threadId === threadId && session.hostId === hostId && session.deviceId === deviceId,
    )?.openedAt ?? null
  );
};

/** Lets go of a drop-down's device, now or when its computer is back, and leaves it running. */
export function closeDropdownDevice(
  ref: ScopedThreadRef,
  { hostId, deviceId }: { readonly hostId: string; readonly deviceId: string },
  openedAt = openedAtOf(ref, hostId, deviceId),
) {
  const isSame = (entry: ClosingDevice) =>
    entry.environmentId === ref.environmentId &&
    entry.threadId === ref.threadId &&
    entry.hostId === hostId &&
    entry.deviceId === deviceId;
  // Only the last session on a device can still be there.
  useDropdownCloses.setState(({ devices }) => ({
    devices: [...devices.filter((entry) => !isSame(entry)), { ...ref, hostId, deviceId, openedAt }],
  }));
  closeIfPossible("devices", ref.environmentId);
}

/**
 * Lets go of what a closed drop-down tile showed. A chat keeps its device for its agent; a drop-down
 * tab has none, so its device goes with the tile.
 */
export function closeWithDropdownTile(ref: ScopedThreadRef, surface: RightPanelSurface) {
  if (surface.kind === "preview" && surface.resourceId) closeDropdownPage(ref, surface.resourceId);
  if (surface.kind === "device" && surface.target) closeDropdownDevice(ref, surface.target);
}

/** App-lifetime: finishes remembered closes at the start and each time their computer is back. */
export function startDropdownCloses(): () => void {
  const watched = {
    pages: new Map<EnvironmentId, () => void>(),
    devices: new Map<EnvironmentId, () => void>(),
  };
  const watch = () => {
    for (const kind of KINDS) {
      const waiting = new Set(
        useDropdownCloses.getState()[kind].map(({ environmentId }) => environmentId),
      );
      for (const [environmentId, stop] of watched[kind]) {
        if (waiting.has(environmentId)) continue;
        watched[kind].delete(environmentId);
        stop();
      }
      for (const environmentId of waiting) {
        if (watched[kind].has(environmentId)) continue;
        const stop = appAtomRegistry.subscribe(canCloseAtoms(kind)(environmentId), () =>
          closeIfPossible(kind, environmentId),
        );
        watched[kind].set(environmentId, stop);
      }
    }
  };
  watch();
  for (const kind of KINDS)
    for (const environmentId of watched[kind].keys()) closeIfPossible(kind, environmentId);
  const unsubscribe = useDropdownCloses.subscribe(watch);
  return () => {
    unsubscribe();
    for (const kind of KINDS) for (const stop of watched[kind].values()) stop();
  };
}
