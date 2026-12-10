import { memo, useLayoutEffect, useRef, useState, type ComponentProps } from "react";

import { Textarea } from "../ui/textarea";

// Renders again only when a prop other than the note changes.
const NoteTextarea = memo(Textarea);

/**
 * A question's note field, uncontrolled. React writes a controlled textarea's text into its child
 * node on every keystroke, and through the app's `:has()` rules that restyles the whole page. A
 * note changed outside the field, such as an image marker or a carried note, is copied into it.
 * Give it stable handlers, or each keystroke renders the textarea again.
 */
export function QuestionNoteField({
  value,
  ...props
}: Omit<ComponentProps<typeof Textarea>, "value" | "defaultValue" | "ref"> & {
  readonly value: string;
}) {
  const [initialValue] = useState(value);
  const wrapperRef = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- copies a note changed outside the field into the uncontrolled textarea
  useLayoutEffect(() => {
    const field = wrapperRef.current?.querySelector("textarea");
    if (field && field.value !== value) field.value = value;
  }, [value]);
  return (
    <span ref={wrapperRef} className="contents">
      <NoteTextarea {...props} defaultValue={initialValue} />
    </span>
  );
}
