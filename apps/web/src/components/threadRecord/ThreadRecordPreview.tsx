import type { ThreadRecordPreview } from "@weave/contracts";
import {
  SideToolCopyButton,
  SideToolEmpty,
  SideToolTable,
  useSideToolCopy,
} from "../SideToolFrame";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function RecordBudget({ budget }: { budget: ThreadRecordPreview["budget"] }) {
  const { estimatedTokens, maxTokens } = budget;
  const over = estimatedTokens > maxTokens;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            className={over ? "block text-destructive" : "block text-muted-foreground"}
          />
        }
      >
        <meter
          value={Math.min(estimatedTokens, maxTokens)}
          max={maxTokens}
          aria-label="Thread record token budget for confirmed entries"
          className="mr-1 h-2 w-10 [appearance:none] [&::-webkit-meter-bar]:border-0 [&::-webkit-meter-bar]:bg-muted [&::-webkit-meter-optimum-value]:bg-current [&::-moz-meter-bar]:bg-current"
        />
        <span className="tabular-nums">
          {estimatedTokens.toLocaleString()} / {maxTokens.toLocaleString()} tokens
          {over ? ` (over by ${(estimatedTokens - maxTokens).toLocaleString()})` : ""}
        </span>
      </TooltipTrigger>
      <TooltipPopup>Estimated tokens for confirmed entries</TooltipPopup>
    </Tooltip>
  );
}

export function RecordPreview({ preview }: { preview: ThreadRecordPreview }) {
  const copy = useSideToolCopy();
  return (
    <>
      <p className="px-2 py-1.5 text-xs text-muted-foreground">
        After the next compaction and at the start of a same-project fork that inherits this record.
        Only confirmed entries in force are included.
      </p>
      {preview.entries.length === 0 ? (
        <SideToolEmpty>The agent receives no thread record.</SideToolEmpty>
      ) : (
        <SideToolTable
          label="Delivered thread record"
          headings={{
            text: "Delivered text",
            tokens: <span className="block text-right">Estimated tokens</span>,
            copy: <span className="sr-only">Copy</span>,
          }}
        >
          {[
            {
              key: "header",
              label: "Record heading",
              text: preview.header,
              estimatedTokens: preview.headerTokens,
            },
            ...preview.entries.map(({ entry, text, estimatedTokens }) => ({
              key: entry.id,
              label: entry.label,
              text,
              estimatedTokens,
            })),
          ].map(({ key, label, text, estimatedTokens }) => (
            <tr key={key}>
              <td className="w-full">
                <pre className="wrap-anywhere whitespace-pre-wrap">{text}</pre>
              </td>
              <td className="text-right tabular-nums">{estimatedTokens}</td>
              <td>
                <SideToolCopyButton
                  label={`Copy delivered text for ${label}`}
                  copied={copy.isCopied(key)}
                  onCopy={() => void copy.copy(text, key)}
                />
              </td>
            </tr>
          ))}
          <tr>
            <td className="font-medium">Total estimated tokens</td>
            <td className="text-right tabular-nums">{preview.estimatedTokens}</td>
            <td />
          </tr>
        </SideToolTable>
      )}
    </>
  );
}
