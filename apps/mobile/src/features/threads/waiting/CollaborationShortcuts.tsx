import { ComposerInlineControl } from "../../../components/ComposerToolbar";

export function CollaborationShortcuts(props: {
  readonly size: "regular" | "large";
  readonly onOpenCollaboration: () => void;
}) {
  return (
    <ComposerInlineControl
      size={props.size}
      icon="person.badge.clock"
      label="Collaboration"
      iconOnly
      showChevron={false}
      accessibilityHint="Shows questions, answers, tasks, flagged passages, history and other threads waiting on you"
      onPress={props.onOpenCollaboration}
    />
  );
}
