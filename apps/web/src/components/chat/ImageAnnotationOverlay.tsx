import {
  addStrokePoint,
  openStrokePath,
  startStroke,
  type StrokeGeometry,
} from "@t3tools/shared/annotationStroke";
import { EraserIcon, PencilIcon, Undo2Icon } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";

import { createCanvas, encodeCanvas } from "../../lib/imageCompression";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

type Tool = "draw" | "erase";

interface Stroke {
  id: number;
  color: string;
  width: number;
  path: string;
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
const COLORS = [
  { label: "Red", value: "#ef4444" },
  { label: "Orange", value: "#f59e0b" },
  { label: "Green", value: "#22c55e" },
  { label: "Blue", value: "#3b82f6" },
  { label: "White", value: "#ffffff" },
  { label: "Black", value: "#000000" },
] as const;

async function flattenImage(
  file: File,
  strokes: readonly Stroke[],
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
    for (const stroke of strokes) {
      context.strokeStyle = stroke.color;
      context.lineWidth = stroke.width;
      context.stroke(new Path2D(stroke.path));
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
  const [strokes, setStrokes] = useState<readonly Stroke[]>([]);
  const [history, setHistory] = useState<readonly (readonly Stroke[])[]>([]);
  const [failed, setFailed] = useState(false);
  const nextId = useRef(0);
  const liveLayer = useRef<SVGGElement>(null);
  const activeStroke = useRef<ActiveStroke | null>(null);
  const drawRef = useRef<HTMLButtonElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves focus into the toolbar when its portal mounts
  useEffect(() => {
    drawRef.current?.focus({ preventScroll: true });
  }, []);

  function commit(next: readonly Stroke[]) {
    setHistory([...history, strokes]);
    setStrokes(next);
  }

  function undo() {
    const previous = history.at(-1);
    if (!previous || saving || activeStroke.current) return;
    setHistory(history.slice(0, -1));
    setStrokes(previous);
  }

  async function save(reset: boolean) {
    if (saving || activeStroke.current) return;
    if (!reset && strokes.length === 0) {
      onExit();
      return;
    }
    setSaving(true);
    setFailed(false);
    try {
      const edited = reset ? null : await flattenImage(file, strokes, size);
      if (await onSave(edited)) {
        onExit();
        return;
      }
    } catch {
      // Leave the draft and strokes intact if encoding fails.
    }
    setFailed(true);
    setSaving(false);
  }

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
      const id = (event.target as Element).getAttribute("data-stroke-id");
      if (id !== null) commit(strokes.filter((stroke) => stroke.id !== Number(id)));
      return;
    }
    const { x, y, scale } = point(event);
    const stroke = { id: nextId.current++, color, width: 4 * scale };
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
    if (event.type !== "pointerup" || active.geometry.points.length < 2) return;
    const path = [...active.closedPaths, openStrokePath(active.geometry)].join(" ");
    commit([...strokes, { ...active.stroke, path }]);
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
          tool === "draw" ? "cursor-crosshair" : "cursor-pointer",
        )}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={finish}
        onLostPointerCapture={finish}
      >
        {strokes.map((stroke) => (
          <path
            key={stroke.id}
            d={stroke.path}
            stroke={stroke.color}
            strokeWidth={stroke.width}
            data-stroke-id={stroke.id}
          />
        ))}
        <g ref={liveLayer} />
      </svg>
      {createPortal(
        <div
          role="group"
          aria-label="Image markup"
          className="flex w-max max-w-[92vw] shrink-0 flex-wrap items-center justify-center gap-1 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          onKeyDown={(event) => {
            if (saving || event.defaultPrevented) return;
            const key = event.key.toLowerCase();
            if ((event.ctrlKey || event.metaKey) && !event.shiftKey && key === "z") {
              event.preventDefault();
              undo();
            } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
              if (key === "d") setTool("draw");
              if (key === "e") setTool("erase");
            }
          }}
        >
          <Button
            ref={drawRef}
            variant={tool === "draw" ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label="Draw (D)"
            aria-pressed={tool === "draw"}
            disabled={saving}
            onClick={() => setTool("draw")}
          >
            <PencilIcon />
          </Button>
          <Button
            variant={tool === "erase" ? "secondary" : "ghost"}
            size="icon-sm"
            aria-label="Erase stroke (E)"
            aria-pressed={tool === "erase"}
            disabled={saving}
            onClick={() => setTool("erase")}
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
                  setTool("draw");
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
            disabled={history.length === 0 || saving}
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
          <Button size="sm" disabled={saving} onClick={() => void save(false)}>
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
