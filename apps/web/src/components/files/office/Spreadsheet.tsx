import * as Schema from "effect/Schema";
import { observeResize } from "~/lib/observeResize";
import { useEffect, useRef, useState } from "react";
import {
  cellAtPoint,
  normalizeRange,
  selectionAt,
  selectionKeyReducer,
  extendTo,
  hyperlinkAtCell,
  safeExternalHyperlink,
  parseHyperlinkLocation,
  type Selection,
  type CellAddr,
} from "@betteroffice/xlsx/headless";
import { FileSurfaceLoading, FileSurfaceNotice } from "../fileSurfaceChrome";
import type { WorkbookView } from "../officePreviewProtocol";
import { createWorkerClient, SupersededError } from "./worker-rpc";
import type { SheetLayout, SheetMethods, SheetFrameRequest, SheetTab } from "./sheet-protocol";
import {
  coverMerges,
  selectCell,
  lastCell,
  settleMerges,
  skipHidden,
  columnName,
} from "./sheet-cells";
import {
  paintCells,
  paintHeaders,
  paintSelection,
  shiftGrid,
  headerHeight,
  type Painted,
} from "./sheet-paint";
import { externalUrl } from "./links";
import { bufferedViewport, cachedViewport, retainCachedViewport } from "./sheet-viewport";

const isSupersededError = Schema.is(SupersededError);

type Client = ReturnType<typeof createWorkerClient<SheetMethods>>;
type Opened = {
  engine: Client;
  tabs: readonly SheetTab[];
  layout: SheetLayout;
  target?: CellAddr | undefined;
};
export default function Spreadsheet(props: {
  bytes: ArrayBuffer;
  view: WorkbookView;
  onDetails: (text: string) => void;
  onError: (cause: unknown) => void;
}) {
  const { onError, bytes: source, onDetails, view } = props;
  const [opened, setOpened] = useState<Opened>();
  const [error, setError] = useState("");
  const picking = useRef<AbortController | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Open the workbook worker and cancel workbook and sheet requests when the source changes or unmounts.
  useEffect(() => {
    const controller = new AbortController();
    const worker = new Worker(new URL("./spreadsheet.worker.ts", import.meta.url), {
      type: "module",
    });
    const engine = createWorkerClient<SheetMethods>(worker);
    const fail = (cause: unknown) => {
      if (!controller.signal.aborted) onError(cause);
    };
    worker.addEventListener("error", fail);
    worker.addEventListener("messageerror", fail);
    const bytes = source.slice(0);
    void engine
      .call("open", { bytes, view }, { transfer: [bytes], signal: controller.signal })
      .then((value) => {
        if (!value) throw new Error("This workbook has no visible sheets.");
        setOpened({ ...value, engine });
        onDetails(`${value.tabs.length} sheet${value.tabs.length === 1 ? "" : "s"}`);
      })
      .catch(fail);
    return () => {
      controller.abort();
      picking.current?.abort();
      engine.close();
    };
  }, [source, view, onDetails, onError]);
  const show = (sheet: number, target?: CellAddr) => {
    if (!opened) return;
    picking.current?.abort();
    if (sheet === opened.layout.info.activeSheet) return;
    const controller = new AbortController();
    picking.current = controller;
    void opened.engine
      .call("show", { sheet }, { signal: controller.signal })
      .then((layout) => {
        setError("");
        setOpened({ ...opened, layout, target });
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("This sheet could not be opened.");
      });
  };
  if (!opened) return <FileSurfaceLoading />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {error ? <FileSurfaceNotice>{error}</FileSurfaceNotice> : null}
      <SpreadsheetGrid
        key={opened.layout.info.activeSheet}
        engine={opened.engine}
        layout={opened.layout}
        initialCell={opened.target}
        onNavigate={(name, cell) => {
          const tab = opened.tabs.find((tab) => tab.name.toLowerCase() === name.toLowerCase());
          if (tab) show(tab.index, cell);
        }}
      />
      <div
        role="tablist"
        aria-label="Sheets"
        className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-t border-border px-2"
        onKeyDown={(event) => {
          const current = opened.tabs.findIndex(
            (tab) => tab.index === opened.layout.info.activeSheet,
          );
          const next =
            event.key === "ArrowRight"
              ? (current + 1) % opened.tabs.length
              : event.key === "ArrowLeft"
                ? (current + opened.tabs.length - 1) % opened.tabs.length
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? opened.tabs.length - 1
                    : -1;
          if (next < 0) return;
          event.preventDefault();
          const tab = opened.tabs[next];
          if (tab) show(tab.index);
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}
      >
        {opened.tabs.map((tab) => (
          <button
            key={tab.index}
            type="button"
            role="tab"
            aria-selected={tab.index === opened.layout.info.activeSheet}
            tabIndex={tab.index === opened.layout.info.activeSheet ? 0 : -1}
            onClick={() => show(tab.index)}
            className="h-7 shrink-0 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-accent aria-selected:bg-accent aria-selected:text-foreground"
          >
            {tab.name}
          </button>
        ))}
      </div>
    </div>
  );
}

function SpreadsheetGrid(props: {
  engine: Client;
  layout: SheetLayout;
  initialCell: CellAddr | undefined;
  onNavigate: (sheet: string, cell: CellAddr) => void;
}) {
  const { onNavigate, layout, engine, initialCell } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const columnHeaderBand = useRef<HTMLDivElement>(null);
  const rowHeaderBand = useRef<HTMLDivElement>(null);
  const [notice, setNotice] = useState("");
  const [reader, setReader] = useState<{ row: number; col: number; text: string }[]>([]);
  const [active, setActive] = useState({ row: 0, col: 0 });
  const navigate = useRef(onNavigate);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Keep the installed native pointer listener calling the latest navigation handler without restarting the canvas engine.
  useEffect(() => {
    navigate.current = onNavigate;
  }, [onNavigate]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Own canvas painting, worker requests, resize observation, and native scroll, keyboard, and pointer listeners for this sheet.
  useEffect(() => {
    const root = scroller.current;
    const target = canvas.current;
    const space = spacer.current;
    const columns = columnHeaderBand.current;
    const rows = rowHeaderBand.current;
    if (!root || !target || !space || !columns || !rows) return;
    const context = target.getContext("2d");
    if (!context) return;
    const controller = new AbortController();
    const sheetMetrics = {
      info: layout.info,
      chartWidth: layout.chartWidth,
      chartHeight: layout.chartHeight,
    };
    const sheet = sheetMetrics.info.activeSheet;
    const frozen = { rows: sheetMetrics.info.frozenRows, cols: sheetMetrics.info.frozenCols };
    const headers = { width: 44, height: headerHeight };
    const interaction = {
      selection: selectionAt(initialCell ?? { row: 0, col: 0 }),
      drag: false,
      resizing: undefined as
        | {
            axis: "row" | "column";
            pointerId: number;
            index: number;
            start: number;
            edge: number;
            delta: number;
          }
        | undefined,
      resizingPending: false,
      header: undefined as "row" | "column" | "all" | undefined,
      pressed: undefined as { row: number; col: number } | undefined,
    };
    const frameState = {
      painted: undefined as Painted | undefined,
      grid: undefined as ReturnType<typeof shiftGrid> | undefined,
      raf: 0,
      requested: "",
      sent: 0,
      received: 0,
      readController: undefined as AbortController | undefined,
    };
    const scrollState = {
      end: undefined as { x: number; y: number } | undefined,
      left: sheetMetrics.info.initialScrollX,
      top: sheetMetrics.info.initialScrollY,
      drawn: { x: sheetMetrics.info.initialScrollX, y: sheetMetrics.info.initialScrollY },
      reachX: 0,
      reachY: 0,
    };
    const range = () => coverMerges(normalizeRange(interaction.selection), layout.merges);
    const at = (cell: CellAddr) => selectCell(cell, layout.merges, layout.hidden);
    const schedule = () => {
      if (frameState.raf || controller.signal.aborted) return;
      frameState.raf = requestAnimationFrame(() => {
        frameState.raf = 0;
        paint();
      });
    };
    const resizeArea = () => {
      const width = Math.min(
        (scrollState.end?.x ?? Infinity) + (frameState.painted?.frame.frozen.width ?? 0),
        Math.max(
          sheetMetrics.info.contentWidth,
          sheetMetrics.chartWidth,
          scrollState.reachX,
          scrollState.left + root.clientWidth,
        ) + root.clientWidth,
      );
      const height = Math.min(
        (scrollState.end?.y ?? Infinity) + (frameState.painted?.frame.frozen.height ?? 0),
        Math.max(
          sheetMetrics.info.contentHeight,
          sheetMetrics.chartHeight,
          scrollState.reachY,
          scrollState.top + root.clientHeight,
        ) + root.clientHeight,
      );
      space.style.width = `${headers.width + width}px`;
      space.style.height = `${headers.height + height}px`;
    };
    const paint = () => {
      const ratio = window.devicePixelRatio || 1;
      const width = root.clientWidth;
      const height = root.clientHeight;
      const size = { width: width - headers.width, height: height - headers.height };
      if (size.width <= 0 || size.height <= 0) return;
      columns.style.width = `${size.width}px`;
      rows.style.height = `${size.height}px`;
      scrollState.left = root.scrollLeft;
      scrollState.top = root.scrollTop;
      resizeArea();
      const viewport = { x: scrollState.left, y: scrollState.top, ...size };
      scrollState.drawn = frameState.painted
        ? cachedViewport(frameState.painted.frame.viewport, viewport)
        : viewport;
      const input: SheetFrameRequest = {
        sheet,
        x: scrollState.left,
        y: scrollState.top,
        ...size,
        ratio,
        offset: { x: 0, y: 0 },
        wider: bufferedViewport(viewport),
      };
      const key = JSON.stringify(input);
      const needsFrame =
        !frameState.painted ||
        frameState.requested === "" ||
        scrollState.drawn.x !== scrollState.left ||
        scrollState.drawn.y !== scrollState.top ||
        frameState.painted.request.width !== size.width ||
        frameState.painted.request.height !== size.height ||
        frameState.painted.request.ratio !== ratio;
      if (needsFrame && key !== frameState.requested) {
        frameState.requested = key;
        frameState.sent += 1;
        const order = frameState.sent;
        void engine
          .call("frame", input, { key: "frame", signal: controller.signal })
          .then((reply) => {
            if (order < frameState.received || controller.signal.aborted) {
              reply?.bitmap.close();
              return;
            }
            frameState.received = order;
            if (!reply) {
              if (frameState.requested === key) frameState.requested = "";
              setNotice("These cells could not be drawn. Try scrolling to another area.");
              return;
            }
            if (
              frameState.painted &&
              retainCachedViewport(frameState.painted.frame.viewport, reply.viewport, {
                x: root.scrollLeft,
                y: root.scrollTop,
                width: root.clientWidth - headers.width,
                height: root.clientHeight - headers.height,
              })
            ) {
              reply.bitmap.close();
              if (frameState.requested === key)
                frameState.requested = JSON.stringify(frameState.painted.request);
              return;
            }
            setNotice("");
            frameState.painted?.frame.bitmap.close();
            frameState.painted = { request: input, frame: reply };
            scrollState.end = reply.end;
            schedule();
          })
          .catch((cause: unknown) => {
            if (!isSupersededError(cause) && !controller.signal.aborted) {
              if (frameState.requested === key) frameState.requested = "";
              setNotice("These cells could not be drawn.");
            }
          });
      }
      if (
        target.width !== Math.round(width * ratio) ||
        target.height !== Math.round(height * ratio)
      ) {
        target.width = Math.round(width * ratio);
        target.height = Math.round(height * ratio);
        target.style.width = `${width}px`;
        target.style.height = `${height}px`;
      }
      if (!frameState.painted) {
        context.fillStyle = "#fff";
        context.fillRect(0, 0, target.width, target.height);
        return;
      }
      paintCells(context, frameState.painted, { ratio, headers, ...scrollState.drawn, ...size });
      frameState.grid =
        frameState.painted.frame.grid &&
        shiftGrid(frameState.painted.frame.grid, frozen, frameState.painted.frame.frozen, {
          x: frameState.painted.frame.viewport.x - scrollState.drawn.x,
          y: frameState.painted.frame.viewport.y - scrollState.drawn.y,
        });
      if (!frameState.grid) return;
      const anchor = interaction.selection.anchor;
      paintSelection(context, {
        grid: frameState.grid,
        ratio,
        headers,
        ...size,
        range: range(),
        active: coverMerges(
          { top: anchor.row, left: anchor.col, bottom: anchor.row, right: anchor.col },
          layout.merges,
        ),
      });
      paintHeaders(context, {
        grid: frameState.grid,
        ratio,
        headers,
        width,
        height,
        selected: range(),
      });
      if (interaction.resizing) {
        const edge = interaction.resizing.edge + interaction.resizing.delta;
        context.save();
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.strokeStyle = "#217346";
        context.lineWidth = 1;
        context.setLineDash([4, 3]);
        context.beginPath();
        if (interaction.resizing.axis === "column") {
          context.moveTo(edge + headers.width, 0);
          context.lineTo(edge + headers.width, height);
        } else {
          context.moveTo(0, edge + headers.height);
          context.lineTo(width, edge + headers.height);
        }
        context.stroke();
        context.restore();
      }
    };
    const read = () => {
      const focus = interaction.selection.focus;
      setActive(focus);
      frameState.readController?.abort();
      frameState.readController = new AbortController();
      const top = Math.max(0, focus.row - 5);
      const left = Math.max(0, focus.col - 3);
      const range = {
        top,
        left,
        bottom: Math.min(lastCell.row, top + 10),
        right: Math.min(lastCell.col, left + 6),
      };
      void engine
        .call(
          "cells",
          { sheet, range },
          { key: "reader", signal: frameState.readController.signal },
        )
        .then((rows) => {
          if (!controller.signal.aborted)
            setReader(
              rows.flatMap((row, r) =>
                row.map((text, c) => ({ row: top + r, col: left + c, text })),
              ),
            );
        })
        .catch(() => undefined);
    };
    const select = (next: Selection) => {
      interaction.selection = next;
      read();
      schedule();
    };
    const reveal = () => {
      const cell = interaction.selection.focus;
      void engine
        .call("position", { sheet, cell }, { key: "position", signal: controller.signal })
        .then((position) => {
          if (!position || controller.signal.aborted) return;
          const panes = frameState.painted?.frame.frozen ?? { width: 0, height: 0 };
          const place = (start: number, next: number, current: number, visible: number) =>
            start < current ? start : next > current + visible ? next - visible : current;
          const x =
            cell.col < sheetMetrics.info.frozenCols
              ? scrollState.left
              : place(
                  position.start.x,
                  position.next.x,
                  scrollState.left,
                  root.clientWidth - headers.width - panes.width,
                );
          const y =
            cell.row < sheetMetrics.info.frozenRows
              ? scrollState.top
              : place(
                  position.start.y,
                  position.next.y,
                  scrollState.top,
                  root.clientHeight - headers.height - panes.height,
                );
          scrollState.reachX = Math.max(scrollState.reachX, x + root.clientWidth);
          scrollState.reachY = Math.max(scrollState.reachY, y + root.clientHeight);
          resizeArea();
          root.scrollTo({ left: Math.max(0, x), top: Math.max(0, y) });
          schedule();
        })
        .catch(() => undefined);
    };
    const hit = (event: PointerEvent) => {
      if (!frameState.grid) return;
      const rect = target.getBoundingClientRect();
      const x = event.clientX - rect.left - headers.width;
      const y = event.clientY - rect.top - headers.height;
      const frame = frameState.painted?.frame;
      if (
        frame &&
        ((x >= frame.frozen.width &&
          x < frame.frozen.width + frame.viewport.x - scrollState.drawn.x) ||
          (y >= frame.frozen.height &&
            y < frame.frozen.height + frame.viewport.y - scrollState.drawn.y))
      )
        return;
      const cell = cellAtPoint(
        frameState.grid,
        Math.max(0, Math.min(x, root.clientWidth - headers.width - 1)),
        Math.max(0, Math.min(y, root.clientHeight - headers.height - 1)),
      );
      return cell ? { cell, x, y } : undefined;
    };
    const resizeHit = (event: PointerEvent) => {
      if (!frameState.grid || interaction.resizingPending) return;
      const rect = target.getBoundingClientRect();
      const x = event.clientX - rect.left - headers.width;
      const y = event.clientY - rect.top - headers.height;
      const axis: "row" | "column" | undefined =
        x >= 0 && y < 0 ? "column" : y >= 0 && x < 0 ? "row" : undefined;
      if (!axis) return;
      const offsets = axis === "column" ? frameState.grid.colOffsets : frameState.grid.rowOffsets;
      const indices = axis === "column" ? frameState.grid.colIndices : frameState.grid.rowIndices;
      const start = axis === "column" ? frameState.grid.startCol : frameState.grid.startRow;
      const point = axis === "column" ? x : y;
      for (let i = 1; i < offsets.length; i++) {
        const edge = offsets[i]!;
        const size = edge - offsets[i - 1]!;
        if (edge > 0 && size > 0 && Math.abs(point - edge) <= 4)
          return {
            axis,
            pointerId: event.pointerId,
            index: indices?.[i - 1] ?? start + i - 1,
            start: axis === "column" ? event.clientX : event.clientY,
            delta: 0,
            edge,
          } satisfies NonNullable<typeof interaction.resizing>;
      }
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || interaction.resizingPending || interaction.resizing) return;
      const track = resizeHit(event);
      if (track) {
        event.preventDefault();
        root.focus({ preventScroll: true });
        root.setPointerCapture(event.pointerId);
        interaction.resizing = track;
        interaction.pressed = undefined;
        schedule();
        return;
      }
      const found = hit(event);
      if (!found) return;
      root.focus({ preventScroll: true });
      root.setPointerCapture(event.pointerId);
      interaction.drag = true;
      interaction.header =
        found.x < 0 ? (found.y < 0 ? "all" : "row") : found.y < 0 ? "column" : undefined;
      interaction.pressed = interaction.header ? undefined : found.cell;
      if (found.x < 0 && found.y < 0)
        select({ anchor: { row: lastCell.row, col: lastCell.col }, focus: { row: 0, col: 0 } });
      else if (found.x < 0)
        select({
          anchor: { row: found.cell.row, col: lastCell.col },
          focus: { row: found.cell.row, col: 0 },
        });
      else if (found.y < 0)
        select({
          anchor: { row: lastCell.row, col: found.cell.col },
          focus: { row: 0, col: found.cell.col },
        });
      else select(event.shiftKey ? extendTo(interaction.selection, found.cell) : at(found.cell));
    };
    const pointerMove = (event: PointerEvent) => {
      if (interaction.resizing) {
        if (event.pointerId !== interaction.resizing.pointerId) return;
        const point = interaction.resizing.axis === "column" ? event.clientX : event.clientY;
        interaction.resizing.delta = Math.round(point - interaction.resizing.start);
        schedule();
        return;
      }
      const hovered = resizeHit(event);
      root.style.cursor = hovered ? (hovered.axis === "column" ? "col-resize" : "row-resize") : "";
      if (!interaction.drag) return;
      const found = hit(event);
      if (found && interaction.header !== "all")
        select(
          extendTo(interaction.selection, {
            row: interaction.header === "column" ? 0 : found.cell.row,
            col: interaction.header === "row" ? 0 : found.cell.col,
          }),
        );
    };
    const pointerUp = (event: PointerEvent) => {
      if (interaction.resizing) {
        if (event.pointerId !== interaction.resizing.pointerId) return;
        const track = interaction.resizing;
        interaction.resizing = undefined;
        root.style.cursor = "";
        root.releasePointerCapture(event.pointerId);
        schedule();
        if (track.delta === 0) return;
        interaction.resizingPending = true;
        setNotice("Resizing preview...");
        void engine
          .call(
            "resize",
            { sheet, axis: track.axis, index: track.index, delta: track.delta },
            { signal: controller.signal },
          )
          .then((nextLayout) => {
            if (controller.signal.aborted) return;
            sheetMetrics.info = nextLayout.info;
            sheetMetrics.chartWidth = nextLayout.chartWidth;
            sheetMetrics.chartHeight = nextLayout.chartHeight;
            frameState.painted?.frame.bitmap.close();
            frameState.painted = undefined;
            frameState.grid = undefined;
            frameState.sent += 1;
            frameState.received = frameState.sent;
            frameState.requested = "";
            scrollState.end = undefined;
            schedule();
          })
          .catch(() => {
            if (!controller.signal.aborted) setNotice("This row or column could not be resized.");
          })
          .finally(() => {
            interaction.resizingPending = false;
          });
        return;
      }
      interaction.drag = false;
      const found = hit(event);
      if (
        !found ||
        !interaction.pressed ||
        found.cell.row !== interaction.pressed.row ||
        found.cell.col !== interaction.pressed.col
      )
        return;
      const cell = at(found.cell).anchor;
      const list = frameState.painted?.frame;
      if (!list) return;
      const link = hyperlinkAtCell(
        { width: 0, height: 0, commands: [], hyperlinks: [...list.hyperlinks] },
        cell.row,
        cell.col,
      );
      if (!link) return;
      const url = safeExternalHyperlink(link);
      const safe = url && externalUrl(url);
      if (safe) {
        window.open(safe, "_blank", "noopener,noreferrer");
        return;
      }
      const internal =
        link.location &&
        parseHyperlinkLocation(link.location, sheetMetrics.info.sheetNames[sheet] ?? "");
      if (!internal) return;
      if (
        internal.sheetName.toLowerCase() !==
        (sheetMetrics.info.sheetNames[sheet] ?? "").toLowerCase()
      )
        navigate.current(internal.sheetName, { row: internal.row, col: internal.col });
      else {
        select(at({ row: internal.row, col: internal.col }));
        reveal();
      }
    };
    const copy = () => {
      const used = layout.used;
      const selected = range();
      const clipped = {
        ...selected,
        bottom: Math.min(selected.bottom, Math.max(selected.top, used?.bottom ?? 0)),
        right: Math.min(selected.right, Math.max(selected.left, used?.right ?? 0)),
      };
      if ((clipped.bottom - clipped.top + 1) * (clipped.right - clipped.left + 1) > 200_000) {
        setNotice("Select fewer than 200,000 cells to copy.");
        return;
      }
      void engine
        .call("copy", { sheet, range: clipped }, { signal: controller.signal })
        .then((text) => {
          if (text === undefined) throw new Error("No cells");
          return navigator.clipboard.writeText(text);
        })
        .catch(() => {
          if (!controller.signal.aborted) setNotice("The selected cells could not be copied.");
        });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && interaction.resizing) {
        event.preventDefault();
        interaction.resizing = undefined;
        root.style.cursor = "";
        schedule();
        return;
      }
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === "c") {
        event.preventDefault();
        copy();
        return;
      }
      if (event.key === "Tab" || event.altKey || event.isComposing) return;
      const action = selectionKeyReducer(interaction.selection, event, {
        rows: Math.max((layout.used?.bottom ?? 0) + 1, interaction.selection.focus.row + 1),
        cols: Math.max((layout.used?.right ?? 0) + 1, interaction.selection.focus.col + 1),
        rowsPerPage: Math.max(1, Math.floor((root.clientHeight - headerHeight) / 20)),
      });
      if (action.type !== "move") return;
      event.preventDefault();
      select(
        skipHidden(
          interaction.selection.focus,
          settleMerges(
            interaction.selection,
            action.selection,
            layout.merges,
            layout.hidden,
            !command,
          ),
          layout.hidden,
          layout.merges,
        ),
      );
      reveal();
    };
    const cancel = (event: PointerEvent) => {
      if (interaction.resizing && event.pointerId !== interaction.resizing.pointerId) return;
      interaction.drag = false;
      interaction.pressed = undefined;
      interaction.resizing = undefined;
      root.style.cursor = "";
      schedule();
    };
    const leave = () => {
      if (!interaction.drag && !interaction.resizing) root.style.cursor = "";
    };
    root.addEventListener("scroll", schedule);
    root.addEventListener("keydown", key);
    root.addEventListener("pointerdown", pointerDown);
    root.addEventListener("pointermove", pointerMove);
    root.addEventListener("pointerup", pointerUp);
    root.addEventListener("pointercancel", cancel);
    root.addEventListener("lostpointercapture", cancel);
    root.addEventListener("pointerleave", leave);
    const unobserve = observeResize(root, schedule);
    window.addEventListener("resize", schedule);
    resizeArea();
    root.scrollTo({ left: scrollState.left, top: scrollState.top });
    if (initialCell) {
      interaction.selection = at(initialCell);
      reveal();
    }
    read();
    schedule();
    return () => {
      controller.abort();
      frameState.readController?.abort();
      cancelAnimationFrame(frameState.raf);
      unobserve();
      window.removeEventListener("resize", schedule);
      frameState.painted?.frame.bitmap.close();
      root.removeEventListener("scroll", schedule);
      root.removeEventListener("keydown", key);
      root.removeEventListener("pointerdown", pointerDown);
      root.removeEventListener("pointermove", pointerMove);
      root.removeEventListener("pointerup", pointerUp);
      root.removeEventListener("pointercancel", cancel);
      root.removeEventListener("lostpointercapture", cancel);
      root.removeEventListener("pointerleave", leave);
    };
  }, [engine, layout, initialCell]);
  return (
    <div className="relative flex min-h-0 flex-1">
      <div
        ref={scroller}
        dir="ltr"
        tabIndex={0}
        role="grid"
        aria-label={layout.info.sheetNames[layout.info.activeSheet]}
        aria-readonly="true"
        aria-multiselectable="true"
        aria-rowcount={lastCell.row + 1}
        aria-colcount={lastCell.col + 1}
        aria-activedescendant={`office-cell-${active.row}-${active.col}`}
        className="relative min-h-0 min-w-0 flex-1 select-none overflow-auto bg-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div
          ref={spacer}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0"
        />
        <div aria-hidden="true" className="sticky left-0 top-0 h-0 w-0">
          <canvas ref={canvas} className="absolute left-0 top-0 block" />
          <div ref={columnHeaderBand} className="absolute left-11 top-0 h-5 touch-none" />
          <div ref={rowHeaderBand} className="absolute left-0 top-5 w-11 touch-none" />
        </div>
        <div className="sr-only">
          {[...new Set(reader.map((cell) => cell.row))].map((row) => (
            <div key={row} role="row" aria-rowindex={row + 1}>
              {reader
                .filter((cell) => cell.row === row)
                .map((cell) => (
                  <span
                    key={cell.col}
                    role="gridcell"
                    id={`office-cell-${cell.row}-${cell.col}`}
                    aria-colindex={cell.col + 1}
                    aria-label={`${columnName(cell.col)}${cell.row + 1}`}
                  >
                    {cell.text}
                  </span>
                ))}
            </div>
          ))}
        </div>
      </div>
      {notice ? (
        <div
          role="status"
          className="absolute inset-x-3 bottom-3 rounded-md bg-background p-2 text-xs text-foreground shadow-md"
        >
          {notice}
        </div>
      ) : null}
    </div>
  );
}
