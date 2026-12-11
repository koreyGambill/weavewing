import { formatAttachmentSize } from "@weave/client-runtime/state/attachments";
import { ImageIcon, Maximize2Icon, Trash2Icon } from "lucide-react";

import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { ContextChip, ContextChipLabel, type ContextChipKind } from "../ContextChip";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

export interface NoteImage {
  readonly id: string;
  readonly name: string;
  readonly previewUrl?: string | undefined;
  readonly sizeBytes?: number | undefined;
}

/** More images than this show as one glyph with their count. */
const MAX_GLYPHS = 3;

/**
 * The images a chip's note carries, as small image glyphs after the chip. Each glyph opens a
 * preview with Open and, where `onRemove` is given, Remove image. Past three images one glyph
 * shows their count and opens them all.
 */
export function NoteImageGlyphs(props: {
  readonly images: ReadonlyArray<NoteImage>;
  /** Whose images they are, such as `Q1`, for the glyphs' accessible names. */
  readonly owner: string;
  readonly kind: ContextChipKind;
  readonly onOpen: (imageId: string) => void;
  readonly onRemove?: ((imageId: string) => void) | undefined;
  /** Marks the preview as the composer's own layer, so its buttons keep the composer open. */
  readonly composerLayer?: boolean | undefined;
}) {
  const { images } = props;
  if (images.length === 0) return null;
  const groups = images.length > MAX_GLYPHS ? [images] : images.map((image) => [image] as const);
  return (
    // Glyphs have no text baseline, so beside a baseline-aligned chip they centre on its line.
    <span data-slot="note-image-glyphs" className="inline-flex items-center gap-0.5 self-center">
      {groups.map((group) => {
        const first = group[0];
        if (first === undefined) return null;
        const label =
          group.length === 1
            ? `Image ${first.name} on ${props.owner}`
            : `${group.length} images on ${props.owner}`;
        return (
          <Popover key={first.id}>
            <PopoverTrigger
              render={
                <ContextChip
                  kind={props.kind}
                  render={<button type="button" />}
                  aria-label={`${label}. Show the image${group.length === 1 ? "" : "s"}`}
                  contentEditable={false}
                />
              }
            >
              <ImageIcon />
              {group.length > 1 ? <ContextChipLabel>{group.length}</ContextChipLabel> : null}
            </PopoverTrigger>
            <PopoverPopup
              side="top"
              width="sm"
              padding="compact"
              {...(props.composerLayer ? composerFloatingLayerProps : {})}
            >
              <PopoverTitle className="sr-only">{label}</PopoverTitle>
              <ul className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
                {group.map((image) => (
                  <NoteImagePreview
                    key={image.id}
                    image={image}
                    onOpen={props.onOpen}
                    onRemove={props.onRemove}
                  />
                ))}
              </ul>
            </PopoverPopup>
          </Popover>
        );
      })}
    </span>
  );
}

function NoteImagePreview(props: {
  readonly image: NoteImage;
  readonly onOpen: (imageId: string) => void;
  readonly onRemove?: ((imageId: string) => void) | undefined;
}) {
  const { image } = props;
  return (
    <li className="flex flex-col gap-1.5">
      {image.previewUrl ? (
        <button
          type="button"
          className="block cursor-zoom-in overflow-hidden rounded-md border border-border bg-muted"
          aria-label={`Open ${image.name}`}
          onClick={() => props.onOpen(image.id)}
        >
          <img src={image.previewUrl} alt="" className="max-h-40 w-full object-contain" />
        </button>
      ) : null}
      <p className="min-w-0 text-xs wrap-anywhere">
        <span className="font-medium">{image.name}</span>
        {image.sizeBytes === undefined ? null : (
          <span className="text-muted-foreground"> {formatAttachmentSize(image.sizeBytes)}</span>
        )}
      </p>
      <div className="flex items-center justify-between gap-2">
        <Button size="xs" variant="outline" onClick={() => props.onOpen(image.id)}>
          <Maximize2Icon />
          Open
        </Button>
        {props.onRemove ? (
          <Button size="xs" variant="outline" onClick={() => props.onRemove?.(image.id)}>
            <Trash2Icon />
            Remove image
          </Button>
        ) : null}
      </div>
    </li>
  );
}
