import {
  isProviderDriverKind,
  PROVIDER_DISPLAY_NAMES,
  type DefaultContextItem,
  type DefaultContextPreview,
} from "@weave/contracts";

import { formatBytes } from "../../../lib/formatBytes";
import { formatCount } from "./threadInspect.logic";

type Category = DefaultContextItem["category"];

const CATEGORY_LABELS: Record<Category, string> = {
  weave: "Weave instructions",
  files: "Instruction files",
  skills: "Skill listing",
  tools: "Weave tools",
  "app-context": "App context",
  custom: "Custom append",
};
const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS) as ReadonlyArray<Category>;

const DELIVERY_LABELS: Record<DefaultContextItem["delivery"], string> = {
  "every-turn": "Every turn",
  "first-prompt": "First prompt",
  "session-start": "Session start",
  "on-demand": "On demand",
};

const STATUS_LABELS: Record<NonNullable<DefaultContextItem["status"]>, string> = {
  expected: "Expected",
  loaded: "Loaded last turn",
  "not-loaded": "Expected, not loaded last turn",
  unexpected: "Loaded last turn, not expected",
  "not-read": "Outside the instruction folders, not read",
  secret: "Credential or state file, not read",
};

/** Deeper link chains still read as nested without pushing labels off a narrow row. */
const MAX_INDENT = 3;

const tokens = (count: number) => `~${formatCount(count)}`;
const plural = (count: number, one: string, many: string) =>
  `${formatCount(count)} ${count === 1 ? one : many}`;

export type DefaultContextRow =
  | {
      readonly kind: "group";
      readonly key: string;
      readonly label: string;
      readonly meta: string;
    }
  | {
      readonly kind: "item";
      readonly key: string;
      readonly label: string;
      /** Not counted, source, delivery, size and status. */
      readonly meta: string;
      readonly tokens: string;
      readonly counted: boolean;
      readonly indent: number;
      readonly attention: boolean;
    };

export interface DefaultContextView {
  readonly provider: string;
  readonly model: string;
  /** Estimated tokens over counted items only. */
  readonly total: string;
  /** Counted bytes and whether Weave's own text is exact. */
  readonly totalDetail: string;
  readonly categories: ReadonlyArray<{ readonly key: Category; readonly text: string }>;
  /** Items that stay out of the total, or null when every item counts. */
  readonly notCounted: string | null;
  readonly lastTurn: {
    readonly capturedAt: string;
    readonly model: string;
    readonly injectedSize: string;
    readonly comparison: string;
  } | null;
  readonly startingPrompt: string | null;
  /** Unsupported providers, unresolved files, server notes and what Weave cannot see. */
  readonly coverage: ReadonlyArray<string>;
  readonly estimateMethod: string;
  readonly rows: ReadonlyArray<DefaultContextRow>;
}

function providerName(driver: string) {
  if (driver === "") return "This provider";
  return (isProviderDriverKind(driver) ? PROVIDER_DISPLAY_NAMES[driver] : undefined) ?? driver;
}

const sumBytes = (items: ReadonlyArray<DefaultContextItem>) =>
  items.reduce((sum, item) => sum + item.bytes, 0);
const sumTokens = (items: ReadonlyArray<DefaultContextItem>) =>
  items.reduce((sum, item) => sum + item.estimatedTokens, 0);

/** Puts each linked file right after the file that links it; an orphan stays where it was. */
function nestUnderParents(items: ReadonlyArray<DefaultContextItem>) {
  const ids = new Set(items.map((item) => item.id));
  const children = new Map<string, DefaultContextItem[]>();
  const roots: DefaultContextItem[] = [];
  for (const item of items) {
    if (item.parentId === undefined || !ids.has(item.parentId)) roots.push(item);
    else children.set(item.parentId, [...(children.get(item.parentId) ?? []), item]);
  }
  const ordered: Array<{ readonly item: DefaultContextItem; readonly level: number }> = [];
  const seen = new Set<string>();
  const visit = (item: DefaultContextItem, level: number) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    ordered.push({ item, level });
    for (const child of children.get(item.id) ?? []) visit(child, level + 1);
  };
  for (const root of roots) visit(root, root.depth ?? 0);
  return ordered;
}

function itemRow(item: DefaultContextItem, level: number): DefaultContextRow {
  return {
    kind: "item",
    key: `item:${item.id}`,
    label: item.label,
    meta: [
      item.counted ? null : "Not counted",
      item.category === "files" && item.status === "unexpected" ? "Provider report" : item.source,
      DELIVERY_LABELS[item.delivery],
      formatBytes(item.bytes),
      item.status === undefined ? null : STATUS_LABELS[item.status],
    ]
      .filter(Boolean)
      .join(" · "),
    tokens: tokens(item.estimatedTokens),
    counted: item.counted,
    indent: Math.min(level, MAX_INDENT),
    attention: item.status === "not-loaded" || item.status === "unexpected",
  };
}

/** The Default context destination's summary and rows. Totals count only counted items. */
export function defaultContextView(preview: DefaultContextPreview): DefaultContextView {
  const provider = providerName(preview.driver);
  const counted = preview.items.filter((item) => item.counted);
  const skipped = preview.items.filter((item) => !item.counted);

  const categories = CATEGORY_ORDER.flatMap((category) => {
    const items = counted.filter((item) => item.category === category);
    return items.length === 0
      ? []
      : [
          {
            key: category,
            text: `${CATEGORY_LABELS[category]} ${tokens(sumTokens(items))} · ${formatBytes(sumBytes(items))}`,
          },
        ];
  });

  const rows = CATEGORY_ORDER.flatMap((category): DefaultContextRow[] => {
    const items = preview.items.filter((item) => item.category === category);
    if (items.length === 0) return [];
    const countedItems = items.filter((item) => item.counted);
    const ordered =
      category === "files"
        ? nestUnderParents(items)
        : items.map((item) => ({ item, level: item.depth ?? 0 }));
    return [
      {
        kind: "group",
        key: `group:${category}`,
        label: CATEGORY_LABELS[category],
        meta: [
          plural(items.length, "item", "items"),
          `${tokens(sumTokens(countedItems))} counted`,
        ].join(" · "),
      },
      ...ordered.map(({ item, level }) => itemRow(item, level)),
    ];
  });

  // Weave's own categories, compared as one total so relabelled parts never read as a change.
  const injectedBytes = sumBytes(
    preview.items.filter(
      (item) =>
        item.category === "weave" || item.category === "app-context" || item.category === "custom",
    ),
  );
  const attention = preview.items.filter(
    (item) => item.status === "not-loaded" || item.status === "unexpected",
  ).length;
  const lastTurn = preview.lastTurn;
  const injectedDelta = lastTurn === null ? 0 : injectedBytes - lastTurn.injectedBytes;
  const comparison =
    lastTurn === null
      ? null
      : [
          injectedDelta === 0
            ? "Preview estimates the same injected size"
            : `Preview estimates ${formatBytes(Math.abs(injectedDelta))} ${injectedDelta > 0 ? "more" : "less"} injected context`,
          attention > 0 ? plural(attention, "file status differs", "file statuses differ") : null,
          !lastTurn.reportsFiles && preview.filesSupported
            ? "No instruction file report for that turn"
            : null,
        ]
          .filter(Boolean)
          .join(" · ");

  const starting = preview.startingContext ?? null;
  const coverage = [
    preview.support === "unsupported" ? `Default context isn't estimated for ${provider}.` : null,
    preview.support !== "unsupported" && !preview.filesSupported
      ? `Instruction files are not resolved for ${provider}.`
      : null,
    ...preview.notes,
    ...preview.notVisible.map((entry) => `Not visible to Weave: ${entry.label}. ${entry.why}`),
  ].filter((line): line is string => line !== null);

  return {
    provider,
    model: preview.model || "Model unknown",
    total: `${tokens(sumTokens(counted))} tokens`,
    totalDetail: [
      formatBytes(sumBytes(counted)),
      preview.support === "exact"
        ? "Weave text exact"
        : preview.support === "estimate"
          ? "Estimate"
          : "Unsupported",
    ].join(" · "),
    categories,
    notCounted:
      skipped.length === 0
        ? null
        : `Excluded from the total · ${plural(skipped.length, "item", "items")} · ${formatBytes(sumBytes(skipped))}`,
    lastTurn:
      lastTurn === null || comparison === null
        ? null
        : {
            capturedAt: lastTurn.capturedAt,
            model: lastTurn.model,
            injectedSize: formatBytes(lastTurn.injectedBytes),
            comparison,
          },
    startingPrompt:
      starting === null
        ? null
        : `The provider reported ${plural(starting.promptTokens, "prompt token", "prompt tokens")} for its conversation's first request, including the first message.`,
    coverage,
    estimateMethod: preview.estimateMethod,
    rows,
  };
}
