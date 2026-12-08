import {
  addStrokePoint,
  openStrokePath,
  startStroke,
  type StrokeGeometry,
} from "@weave/shared/annotationStroke";
import type { PreviewAnnotationPoint, PreviewAnnotationRect } from "@weave/contracts";
import { EraserIcon, MoveUpRightIcon, PencilIcon, TypeIcon, Undo2Icon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isContextMenuOpen } from "../../contextMenuFallback";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isEditableFocused } from "../../lib/editableFocus";
import { createCanvas, encodeCanvas } from "../../lib/imageCompression";
import { cn, isMacPlatform } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const TOOL_SHORTCUTS = { d: "draw", a: "arrow", t: "text", e: "erase" } as const;
type Tool = (typeof TOOL_SHORTCUTS)[keyof typeof TOOL_SHORTCUTS];

interface Stroke {
  kind: "draw" | "arrow";
  id: number;
  color: string;
  width: number;
  path: string;
}

interface TextLabel extends PreviewAnnotationPoint {
  readonly kind: "text";
  readonly id: number;
  readonly color: string;
  readonly outline: string;
  readonly size: number;
  readonly text: string;
  readonly bounds: PreviewAnnotationRect;
}

type Mark = Stroke | TextLabel;

interface LabelDraft {
  readonly anchor: PreviewAnnotationPoint;
  readonly size: number;
  readonly color: string;
  readonly outline: string;
  readonly input: string;
  readonly mark: TextLabel | null;
}

interface ActiveStroke {
  pointerId: number;
  stroke: Omit<Stroke, "path">;
  closedPaths: string[];
  geometry: StrokeGeometry;
  group: SVGGElement;
  path: SVGPathElement;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const LABEL_SCREEN_SIZE = 20;
const LABEL_FONT_FAMILY = "system-ui, sans-serif";
const LABEL_FONT_WEIGHT = 600;
const COLORS = [
  { label: "Red", value: "#ef4444" },
  { label: "Orange", value: "#f59e0b" },
  { label: "Green", value: "#22c55e" },
  { label: "Blue", value: "#3b82f6" },
  { label: "White", value: "#ffffff" },
  { label: "Black", value: "#000000" },
] as const;

function labelColors(color: string) {
  return {
    color,
    outline: color === "#000000" ? "rgba(255,255,255,0.85)" : "rgba(0,0,0,0.6)",
  };
}

function arrowPath(
  from: PreviewAnnotationPoint,
  to: PreviewAnnotationPoint,
  width: number,
  image: { width: number; height: number },
) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const fraction = Math.min(
    1,
    dx === 0 ? 1 : ((dx > 0 ? image.width : 0) - from.x) / dx,
    dy === 0 ? 1 : ((dy > 0 ? image.height : 0) - from.y) / dy,
  );
  const length = Math.hypot(dx, dy) * fraction;
  if (length < width) return null;
  const tip = { x: from.x + dx * fraction, y: from.y + dy * fraction };
  const angle = Math.atan2(dy, dx);
  const head = Math.min(width * 4.5, length * 0.65);
  const headPoint = (angle: number) => ({
    x: tip.x - head * Math.cos(angle),
    y: tip.y - head * Math.sin(angle),
  });
  const left = headPoint(angle - Math.PI / 7);
  const right = headPoint(angle + Math.PI / 7);
  return `M ${from.x} ${from.y} L ${tip.x} ${tip.y} M ${left.x} ${left.y} L ${tip.x} ${tip.y} L ${right.x} ${right.y}`;
}

function labelFont(size: number) {
  return `${LABEL_FONT_WEIGHT} ${size}px ${LABEL_FONT_FAMILY}`;
}

function labelOutlineWidth(size: number) {
  return size / 7;
}

function positionLabel(
  draft: LabelDraft,
  input: string,
  image: { width: number; height: number },
  id: number,
): TextLabel | null {
  const text = input.trim();
  if (!text) return null;
  const surface = createCanvas(1, 1);
  if (!surface) return null;
  const { context } = surface;
  context.font = labelFont(draft.size);
  context.direction = "ltr";
  context.textAlign = "left";
  const unscaled = context.measureText(text);
  const width = unscaled.actualBoundingBoxLeft + unscaled.actualBoundingBoxRight;
  const height = unscaled.actualBoundingBoxAscent + unscaled.actualBoundingBoxDescent;
  const padding = labelOutlineWidth(draft.size) + 2;
  const scale = Math.min(1, image.width / (width + padding), image.height / (height + padding));
  const size = draft.size * scale;
  context.font = labelFont(size);
  const metrics = context.measureText(text);
  const pad = labelOutlineWidth(size) / 2;
  const left = metrics.actualBoundingBoxLeft + pad;
  const right = metrics.actualBoundingBoxRight + pad;
  const top = metrics.actualBoundingBoxAscent + pad;
  const bottom = metrics.actualBoundingBoxDescent + pad;
  const x = Math.max(left, Math.min(draft.anchor.x, image.width - right));
  const y = Math.max(top, Math.min(draft.anchor.y + top, image.height - bottom));
  return {
    kind: "text",
    id,
    x,
    y,
    text,
    size,
    color: draft.color,
    outline: draft.outline,
    bounds: { x: x - left, y: y - top, width: left + right, height: top + bottom },
  };
}

function ImageTextLabel({ label }: { readonly label: TextLabel }) {
  return (
    <text
      x={label.x}
      y={label.y}
      fill={label.color}
      stroke={label.outline}
      strokeWidth={labelOutlineWidth(label.size)}
      fontFamily={LABEL_FONT_FAMILY}
      fontWeight={LABEL_FONT_WEIGHT}
      fontSize={label.size}
      direction="ltr"
      pointerEvents="none"
      className="whitespace-pre [paint-order:stroke]"
    >
      {label.text}
    </text>
  );
}

async function flattenImage(
  file: File,
  marks: readonly Mark[],
  size: { width: number; height: number },
): Promise<File> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const surface = createCanvas(bitmap.width, bitmap.height);
    if (!surface) throw new Error("Canvas is unavailable.");
    const { context } = surface;
    context.drawImage(bitmap, 0, 0);
    context.scale(bitmap.width / size.width, bitmap.height / size.height);
    context.lineCap = "round";
    context.lineJoin = "round";
    for (const mark of marks) {
      if (mark.kind === "text") {
        context.font = labelFont(mark.size);
        context.direction = "ltr";
        context.textAlign = "left";
        context.lineWidth = labelOutlineWidth(mark.size);
        context.strokeStyle = mark.outline;
        context.fillStyle = mark.color;
        context.strokeText(mark.text, mark.x, mark.y);
        context.fillText(mark.text, mark.x, mark.y);
      } else {
        context.strokeStyle = mark.color;
        context.lineWidth = mark.width;
        context.stroke(new Path2D(mark.path));
      }
    }
    const blob = await encodeCanvas(surface.canvas, 0.92, file.type);
    if (!blob) throw new Error("The image could not be encoded.");
    return new File([blob], file.name, { type: blob.type });
  } finally {
    bitmap.close();
  }
}

export function ImageAnnotationOverlay({
  file,
  hasOriginal,
  size,
  toolbar,
  saving,
  setSaving,
  onSave,
  onExit,
}: {
  readonly file: File;
  readonly hasOriginal: boolean;
  readonly size: { width: number; height: number };
  readonly toolbar: HTMLDivElement;
  readonly saving: boolean;
  readonly setSaving: (saving: boolean) => void;
  readonly onSave: (file: File | null) => Promise<boolean>;
  readonly onExit: () => void;
}) {
  const [tool, setTool] = useState<Tool>("draw");
  const [color, setColor] = useState<string>(COLORS[0].value);
  const [marks, setMarks] = useState<readonly Mark[]>([]);
  const [labelDraft, setLabelDraft] = useState<LabelDraft | null>(null);
  const [history, setHistory] = useState<readonly (readonly Mark[])[]>([]);
  const [failed, setFailed] = useState(false);
  const nextId = useRef(0);
  const liveLayer = useRef<SVGGElement>(null);
  const activeStroke = useRef<ActiveStroke | null>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  const attachLabelInput = useStableCallback((input: HTMLInputElement | null) => {
    labelInput.current = input;
    input?.focus({ preventScroll: true });
  });
  const doneButton = useRef<HTMLButtonElement>(null);
  const drawRef = useRef<HTMLButtonElement>(null);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves focus into the toolbar when its portal mounts
  useEffect(() => {
    drawRef.current?.focus({ preventScroll: true });
  }, []);

  function commit(next: readonly Mark[]) {
    setHistory([...history, marks]);
    setMarks(next);
  }

  function finishLabel() {
    if (!labelDraft) return marks;
    setLabelDraft(null);
    if (!labelDraft.mark) return marks;
    nextId.current++;
    const next = [...marks, labelDraft.mark];
    commit(next);
    return next;
  }

  function selectTool(next: Tool) {
    finishLabel();
    setTool(next);
  }

  function cancelLabel() {
    setLabelDraft(null);
    doneButton.current?.focus({ preventScroll: true });
  }

  function undo() {
    if (saving || activeStroke.current) return;
    if (labelDraft) {
      cancelLabel();
      return;
    }
    const previous = history.at(-1);
    if (!previous) return;
    setHistory(history.slice(0, -1));
    setMarks(previous);
  }

  async function save(reset: boolean) {
    if (saving || activeStroke.current) return;
    const next = reset ? marks : finishLabel();
    if (!reset && next.length === 0) {
      onExit();
      return;
    }
    setSaving(true);
    setFailed(false);
    try {
      const edited = reset ? null : await flattenImage(file, next, size);
      if (await onSave(edited)) {
        onExit();
        return;
      }
    } catch {
      // Leave the draft and marks intact if encoding fails.
    }
    setFailed(true);
    setSaving(false);
  }

  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      saving ||
      isCommandPaletteOpen() ||
      isContextMenuOpen()
    ) {
      return;
    }
    const editable = isEditableFocused(event.target);
    if (
      event.key === "Escape" &&
      labelDraft &&
      (!editable || event.target === labelInput.current)
    ) {
      event.preventDefault();
      event.stopPropagation();
      cancelLabel();
      return;
    }
    if (editable) return;
    const key = event.key.toLowerCase();
    const isMac = isMacPlatform(navigator.platform);
    const mod = isMac ? event.metaKey : event.ctrlKey;
    const otherMod = isMac ? event.ctrlKey : event.metaKey;
    if (mod && !otherMod && !event.shiftKey && !event.altKey && key === "z") {
      event.preventDefault();
      undo();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      void save(false);
      return;
    }
    if (Object.hasOwn(TOOL_SHORTCUTS, key)) {
      event.preventDefault();
      selectTool(TOOL_SHORTCUTS[key as keyof typeof TOOL_SHORTCUTS]);
    }
  });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens for toolbar shortcuts and intercepts Escape before the dialog closes
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleKey(event);
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleKey(event);
    };
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keydown", onEscape, true);
    };
  }, []);

  function point(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const scale = size.width / bounds.width;
    return {
      x: Math.round((event.clientX - bounds.left) * scale * 10) / 10,
      y: Math.round((event.clientY - bounds.top) * (size.height / bounds.height) * 10) / 10,
      scale,
    };
  }

  function start(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || saving || activeStroke.current || !liveLayer.current) return;
    event.preventDefault();
    if (tool === "erase") {
      const id = (event.target as Element).getAttribute("data-mark-id");
      if (id !== null) commit(marks.filter((mark) => mark.id !== Number(id)));
      return;
    }
    const { x, y, scale } = point(event);
    if (tool === "text") {
      finishLabel();
      setLabelDraft({
        anchor: { x, y },
        ...labelColors(color),
        size: LABEL_SCREEN_SIZE * scale,
        input: "",
        mark: null,
      });
      labelInput.current?.focus({ preventScroll: true });
      return;
    }
    const stroke = { kind: tool, id: nextId.current++, color, width: 4 * scale };
    const group = document.createElementNS(SVG_NS, "g");
    group.setAttribute("stroke", color);
    group.setAttribute("stroke-width", String(stroke.width));
    liveLayer.current.appendChild(group);
    const path = group.appendChild(document.createElementNS(SVG_NS, "path"));
    event.currentTarget.setPointerCapture(event.pointerId);
    activeStroke.current = {
      pointerId: event.pointerId,
      stroke,
      closedPaths: [],
      geometry: startStroke({ x, y }),
      group,
      path,
    };
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    const active = activeStroke.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const { x, y } = point(event);
    if (active.stroke.kind === "arrow") {
      const path = arrowPath(active.geometry.points[0]!, { x, y }, active.stroke.width, size);
      active.path.setAttribute("d", path ?? "");
      return;
    }
    const closed = addStrokePoint(active.geometry, { x, y });
    if (closed !== null) {
      active.path.setAttribute("d", closed);
      active.closedPaths.push(closed);
      active.path = active.group.appendChild(document.createElementNS(SVG_NS, "path"));
    }
    active.path.setAttribute("d", openStrokePath(active.geometry));
  }

  function finish(event: PointerEvent<SVGSVGElement>) {
    const active = activeStroke.current;
    if (!active || active.pointerId !== event.pointerId) return;
    activeStroke.current = null;
    active.group.remove();
    if (event.type !== "pointerup") return;
    const path =
      active.stroke.kind === "arrow"
        ? arrowPath(active.geometry.points[0]!, point(event), active.stroke.width, size)
        : active.geometry.points.length >= 2
          ? [...active.closedPaths, openStrokePath(active.geometry)].join(" ")
          : null;
    if (path) commit([...marks, { ...active.stroke, path }]);
  }

  return (
    <>
      <svg
        viewBox={`0 0 ${size.width} ${size.height}`}
        preserveAspectRatio="none"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label={`Drawing on ${file.name}`}
        role="img"
        className={cn(
          "absolute inset-0 size-full touch-none",
          tool === "text"
            ? "cursor-text"
            : tool === "erase"
              ? "cursor-pointer"
              : "cursor-crosshair",
        )}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onLostPointerCapture={finish}
      >
        {marks.map((mark) =>
          mark.kind === "text" ? (
            <g key={mark.id}>
              <ImageTextLabel label={mark} />
              {tool === "erase" && (
                <rect {...mark.bounds} fill="transparent" data-mark-id={mark.id} />
              )}
            </g>
          ) : (
            <path
              key={mark.id}
              d={mark.path}
              stroke={mark.color}
              strokeWidth={mark.width}
              data-mark-id={mark.id}
            />
          ),
        )}
        {labelDraft?.mark && <ImageTextLabel label={labelDraft.mark} />}
        <g ref={liveLayer} />
      </svg>
      {labelDraft && (
        <div
          className="absolute z-10 w-48 max-w-full rounded-md bg-popover"
          style={{
            left: `clamp(0px, ${(labelDraft.anchor.x / size.width) * 100}%, calc(100% - 12rem))`,
            top: `clamp(0px, ${(labelDraft.anchor.y / size.height) * 100}% + 1.75rem, calc(100% - 2rem))`,
          }}
        >
          <Input
            ref={attachLabelInput}
            size="compact"
            aria-label="Text label"
            placeholder="Text label"
            value={labelDraft.input}
            onChange={(event) => {
              const input = event.target.value;
              const mark = positionLabel(labelDraft, input, size, nextId.current);
              setLabelDraft({ ...labelDraft, input, mark });
            }}
            onKeyDown={(event) => {
              if (isCommandPaletteOpen() || isContextMenuOpen()) return;
              event.stopPropagation();
              if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== "Enter")
                return;
              event.preventDefault();
              finishLabel();
              doneButton.current?.focus({ preventScroll: true });
            }}
          />
        </div>
      )}
      {createPortal(
        <div
          role="group"
          aria-label="Image markup"
          className="flex w-max max-w-[92vw] shrink-0 flex-wrap items-center justify-center gap-1 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          <Button
            ref={drawRef}
            variant={tool === "draw" ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label="Draw (D)"
            aria-pressed={tool === "draw"}
            disabled={saving}
            onClick={() => selectTool("draw")}
          >
            <PencilIcon />
          </Button>
          <Button
            variant={tool === "arrow" ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label="Draw an arrow (A)"
            aria-pressed={tool === "arrow"}
            disabled={saving}
            onClick={() => selectTool("arrow")}
          >
            <MoveUpRightIcon />
          </Button>
          <Button
            variant={tool === "text" ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label="Add a text label (T)"
            aria-pressed={tool === "text"}
            disabled={saving}
            onClick={() => selectTool("text")}
          >
            <TypeIcon />
          </Button>
          <Button
            variant={tool === "erase" ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label="Erase stroke (E)"
            aria-pressed={tool === "erase"}
            disabled={saving}
            onClick={() => selectTool("erase")}
          >
            <EraserIcon />
          </Button>
          <div role="group" aria-label="Stroke color" className="flex items-center">
            {COLORS.map(({ label, value }) => (
              <button
                key={value}
                type="button"
                aria-pressed={color === value}
                aria-label={label}
                disabled={saving}
                onClick={() => {
                  setColor(value);
                  if (tool === "erase") selectTool("draw");
                  if (labelDraft) {
                    const colors = labelColors(value);
                    setLabelDraft({
                      ...labelDraft,
                      ...colors,
                      mark: labelDraft.mark && { ...labelDraft.mark, ...colors },
                    });
                    labelInput.current?.focus({ preventScroll: true });
                  }
                }}
                className={cn(
                  "grid size-7 place-items-center rounded-md hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  color === value && "bg-accent",
                )}
              >
                <span
                  className="size-4 rounded-full ring-1 ring-foreground/20"
                  style={{ background: value }}
                />
              </button>
            ))}
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Undo stroke"
            disabled={(!labelDraft && history.length === 0) || saving}
            onClick={undo}
          >
            <Undo2Icon />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={!hasOriginal || saving}
            onClick={() => void save(true)}
          >
            Reset to original
          </Button>
          <Button ref={doneButton} size="sm" disabled={saving} onClick={() => void save(false)}>
            Done
          </Button>
          {failed && (
            <p role="alert" className="basis-full px-2 text-center text-xs text-destructive">
              The markup could not be saved.
            </p>
          )}
        </div>,
        toolbar,
      )}
    </>
  );
}
