import type { AppBarMenuItem } from "../../components/ui/AppBar.types";

/**
 * The Headings menu: the chosen ones in their order, each with its moves, then the labels to add.
 * The moves are here as well as on a heading in the list, which shows none without a thread.
 */
export function labelHeadingMenu(
  headings: readonly string[],
  labels: readonly string[],
  onChange: (change: (current: readonly string[]) => readonly string[]) => void,
): AppBarMenuItem[] {
  // Saved headings outlive their labels, and here is where they can be removed.
  if (labels.length + headings.length === 0) return [];
  const move = (label: string, steps: number) =>
    onChange((current) => {
      const from = current.indexOf(label);
      if (from === -1) return current;
      const next = current.filter((entry) => entry !== label);
      next.splice(Math.max(0, from + steps), 0, label);
      return next;
    });
  const items: AppBarMenuItem[] = [
    {
      id: "label-headings:all",
      title: "All labels, A to Z",
      selected: headings.length === 0,
      onPress: () => onChange(() => []),
    },
    ...headings.map((label, index) => ({
      id: `label-headings:name:${label}`,
      title: `${index + 1}. ${label}`,
      items: [
        {
          id: `label-headings:up:${label}`,
          title: "Move up",
          disabled: index === 0,
          onPress: () => move(label, -1),
        },
        {
          id: `label-headings:down:${label}`,
          title: "Move down",
          disabled: index === headings.length - 1,
          onPress: () => move(label, 1),
        },
        {
          id: `label-headings:remove:${label}`,
          title: "Remove heading",
          onPress: () => onChange((current) => current.filter((entry) => entry !== label)),
        },
      ],
    })),
    ...labels
      .filter((label) => !headings.includes(label))
      .map((label) => ({
        id: `label-headings:add:${label}`,
        title: label,
        selected: false,
        onPress: () =>
          onChange((current) => (current.includes(label) ? current : [...current, label])),
      })),
  ];
  return [{ id: "label-headings", title: "Headings", items }];
}
