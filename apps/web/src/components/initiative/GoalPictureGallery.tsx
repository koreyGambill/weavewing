import type { AssetResource, EnvironmentId } from "@weave/contracts";
import { ImageOffIcon } from "lucide-react";
import { useState } from "react";
import { useAssetUrlState } from "../../assets/assetUrls";
import { cn } from "../../lib/utils";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import type { PhaseFile } from "./goalPhases.logic";

export const pictureResource = ({ attachmentId, path, thread }: PhaseFile): AssetResource | null =>
  attachmentId !== undefined
    ? { _tag: "attachment", attachmentId }
    : path === undefined
      ? null
      : { _tag: "media-file", threadId: thread.threadId, path };

function Picture({
  file,
  environmentId,
  wide,
  onOpen,
}: {
  file: PhaseFile;
  environmentId: EnvironmentId;
  wide: boolean;
  onOpen: () => void;
}) {
  const url = useAssetUrlState(environmentId, pictureResource(file));
  const [broken, setBroken] = useState(false);
  const frame = cn(
    "overflow-hidden rounded-lg border border-border bg-muted/40",
    wide ? "h-43" : "h-23 @min-[33rem]/goal:h-33",
  );
  if (broken || url._tag === "Failure")
    return (
      <div
        className={cn(frame, "flex flex-col items-center justify-center gap-1 px-3 text-center")}
      >
        <ImageOffIcon aria-hidden className="size-4 text-muted-foreground" />
        <span className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
          {file.name} is no longer available
        </span>
      </div>
    );
  return (
    <button
      type="button"
      aria-label={`Open ${file.name}`}
      className={cn(
        frame,
        "block w-full cursor-zoom-in outline-none hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
      onClick={onOpen}
    >
      {url._tag === "Success" && (
        <img
          src={url.url}
          alt={file.name}
          loading="lazy"
          decoding="async"
          className="size-full object-cover object-left-top"
          onError={() => setBroken(true)}
        />
      )}
    </button>
  );
}

/** Pictures side by side, each opening in the app's own viewer. */
export function GoalPictureGallery({
  files,
  environmentId,
}: {
  files: readonly PhaseFile[];
  environmentId: EnvironmentId;
}) {
  const [open, setOpen] = useState<ExpandedImagePreview | null>(null);
  if (files.length === 0) return null;
  const images = files.map(({ name, ...file }) => {
    const resource = pictureResource({ name, ...file });
    return {
      src: null,
      name,
      ...(resource === null
        ? {}
        : {
            actionsSource: {
              kind: "image" as const,
              name,
              src: null,
              asset: { environmentId, resource },
            },
          }),
    };
  });
  return (
    <>
      <ul
        aria-label="Pictures"
        className={cn("grid gap-2.5", files.length > 1 ? "grid-cols-2" : "grid-cols-1")}
      >
        {files.map((file, index) => (
          <li key={file.path ?? file.attachmentId} className="min-w-0">
            <Picture
              file={file}
              environmentId={environmentId}
              wide={files.length === 1}
              onOpen={() => setOpen({ images, index })}
            />
            <p className="pt-1 text-xs text-muted-foreground wrap-anywhere">{file.name}</p>
          </li>
        ))}
      </ul>
      {open && <ExpandedImageDialog preview={open} onClose={() => setOpen(null)} />}
    </>
  );
}
