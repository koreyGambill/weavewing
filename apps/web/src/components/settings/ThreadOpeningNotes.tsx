import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { readThreadOpeningNotes } from "../chat/timelineOpeningNotes";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/** Lets a person send us what this app noted, without developer tools. Hidden while there is none. */
export function ThreadOpeningNotes() {
  const [notes] = useState(readThreadOpeningNotes);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  if (notes.length === 0) return null;
  return (
    <SettingsSection title="Threads that opened in the wrong place" id="thread-openings">
      <SettingsRow
        title={
          notes.length === 1 ? "1 note on this device" : `${notes.length} notes on this device`
        }
        description="Sizes, times and the app's version from openings that did not stand at the thread's end. No names or text."
        control={
          <Button
            size="sm"
            variant="outline"
            onClick={() => copyToClipboard(notes.map((note) => JSON.stringify(note)).join("\n"))}
          >
            {isCopied ? "Copied" : "Copy notes"}
          </Button>
        }
      />
    </SettingsSection>
  );
}
