import { areThemesEqual } from "@pierre/diffs";
import { WorkerPoolContext, useWorkerPool } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import DiffsWorker from "@pierre/diffs/worker/worker.js?worker";
import * as Schema from "effect/Schema";
import { use, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { getRenderedAppearance, subscribeRenderedAppearance } from "../hooks/useTheme";
import { DIFF_THEME_NAMES, resolveDiffThemeName } from "../lib/diffRendering";
import { TileAppearanceContext } from "../hooks/tileAppearance";
import type { ThemeAppearance } from "../themePalette";
import { PREFERRED_HIGHLIGHTER } from "../lib/syntaxHighlighting";

export class DiffWorkerError extends Schema.TaggedError<DiffWorkerError>()("DiffWorkerError", {
  operation: Schema.Literals(["create-worker", "get-render-options", "set-render-options"]),
  themeName: Schema.Literals([DIFF_THEME_NAMES.dark, DIFF_THEME_NAMES.light, "both"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Diff worker operation ${this.operation} failed for theme ${this.themeName}.`;
  }
}

const DIFF_WORKER_IDLE_TTL_MS = 30_000;
function resolveDiffWorkerPoolSize() {
  const cores =
    typeof navigator === "undefined" ? 4 : Math.max(1, navigator.hardwareConcurrency || 4);
  return Math.max(2, Math.min(6, Math.floor(cores / 2)));
}
type DiffWorkerPoolEntry = {
  readonly pool: WorkerPoolManager;
  readonly tileSchemes: Map<ThemeAppearance, number>;
  readonly unsubscribeTheme: () => void;
  pendingTheme?: { readonly theme: ReturnType<WorkerPoolManager["getDiffRenderOptions"]>["theme"] };
  mixed: boolean;
  consumers: number;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
};

let sharedWorkerPool: DiffWorkerPoolEntry | undefined;

function applyDiffWorkerTheme(entry: DiffWorkerPoolEntry) {
  const windowScheme = getRenderedAppearance();
  entry.mixed ||= [...entry.tileSchemes.keys()].some((scheme) => scheme !== windowScheme);
  const theme = entry.mixed ? DIFF_THEME_NAMES : resolveDiffThemeName(windowScheme);
  const themeName = typeof theme === "string" ? theme : "both";
  let operation: DiffWorkerError["operation"] = "get-render-options";
  void (async () => {
    try {
      const current = entry.pool.getDiffRenderOptions();
      if (areThemesEqual(entry.pendingTheme?.theme ?? current.theme, theme)) return;
      const request = { theme };
      entry.pendingTheme = request;
      operation = "set-render-options";
      try {
        await entry.pool.setRenderOptions({ ...current, theme });
      } finally {
        if (entry.pendingTheme === request) delete entry.pendingTheme;
      }
    } catch (cause) {
      console.error(new DiffWorkerError({ operation, themeName, cause }));
    }
  })();
}

// The pool follows the window until it needs both palettes to render unlike tiles together.
function createDiffWorkerPool(poolSize: number, scheme: ThemeAppearance | undefined) {
  const windowScheme = getRenderedAppearance();
  const mixed = scheme !== undefined && scheme !== windowScheme;
  const themeName = resolveDiffThemeName(windowScheme);
  const pool = new WorkerPoolManager(
    {
      workerFactory: () => {
        try {
          return new DiffsWorker();
        } catch (cause) {
          throw new DiffWorkerError({ operation: "create-worker", themeName, cause });
        }
      },
      poolSize,
      totalASTLRUCacheSize: 240,
    },
    {
      theme: mixed ? DIFF_THEME_NAMES : themeName,
      preferredHighlighter: PREFERRED_HIGHLIGHTER,
      tokenizeMaxLineLength: 1_000,
      useTokenTransformer: true,
    },
  );
  const entry: DiffWorkerPoolEntry = {
    pool,
    tileSchemes: new Map(),
    unsubscribeTheme: subscribeRenderedAppearance(() => applyDiffWorkerTheme(entry)),
    mixed,
    consumers: 0,
    idleTimer: undefined,
  };
  return entry;
}

// Plain-text views do not queue a highlight task that could retry a blank first render.
function DiffWorkerReady({ children }: { children?: ReactNode }) {
  const workerPool = useWorkerPool();
  const [readyPool, setReadyPool] = useState<WorkerPoolManager>();
  const ready = workerPool
    ? readyPool === workerPool || workerPool.isInitialized() || !workerPool.isWorkingPool()
    : typeof window === "undefined";

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- initializes the diff worker pool and marks it ready when its async startup settles
  useEffect(() => {
    if (ready || !workerPool) return;

    let mounted = true;
    const finish = () => {
      if (mounted) setReadyPool(workerPool);
    };
    void workerPool.initialize().then(finish, finish);
    return () => {
      mounted = false;
    };
  }, [ready, workerPool]);

  return ready ? (
    children
  ) : (
    <div
      role="status"
      className="flex min-h-0 flex-1 items-center justify-center p-4 text-xs text-muted-foreground"
    >
      Loading code...
    </div>
  );
}

// Module-level so the subscribe identity is stable: a new one would release and reacquire
// the shared pool on every render.
function subscribeSharedWorkerPool(onStoreChange: () => void, scheme?: ThemeAppearance) {
  if (typeof window === "undefined") return () => {};
  const entry = (sharedWorkerPool ??= createDiffWorkerPool(resolveDiffWorkerPoolSize(), scheme));
  clearTimeout(entry.idleTimer);
  entry.idleTimer = undefined;
  entry.consumers += 1;
  if (scheme !== undefined) {
    entry.tileSchemes.set(scheme, (entry.tileSchemes.get(scheme) ?? 0) + 1);
    applyDiffWorkerTheme(entry);
  }
  onStoreChange();
  return () => {
    if (scheme !== undefined) {
      const count = entry.tileSchemes.get(scheme)!;
      if (count === 1) entry.tileSchemes.delete(scheme);
      else entry.tileSchemes.set(scheme, count - 1);
    }
    entry.consumers -= 1;
    if (entry.consumers !== 0) return;
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      entry.unsubscribeTheme();
      entry.pool.terminate();
      if (sharedWorkerPool === entry) sharedWorkerPool = undefined;
    }, DIFF_WORKER_IDLE_TTL_MS);
  };
}

const subscribeLightTile = (onStoreChange: () => void) =>
  subscribeSharedWorkerPool(onStoreChange, "light");
const subscribeDarkTile = (onStoreChange: () => void) =>
  subscribeSharedWorkerPool(onStoreChange, "dark");

export function useDiffWorkerPool() {
  const scheme = use(TileAppearanceContext)?.scheme;
  return useSyncExternalStore(
    scheme === "light"
      ? subscribeLightTile
      : scheme === "dark"
        ? subscribeDarkTile
        : subscribeSharedWorkerPool,
    () => sharedWorkerPool?.pool,
    () => undefined,
  );
}

export function DiffWorkerPoolProvider({ children }: { children?: ReactNode }) {
  const workerPool = useDiffWorkerPool();

  return (
    <WorkerPoolContext value={workerPool}>
      <DiffWorkerReady>{children}</DiffWorkerReady>
    </WorkerPoolContext>
  );
}
