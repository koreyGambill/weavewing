import type { KeyboardEvent, ReactNode } from "react";

import { ComposerBanner } from "./ComposerBanner";

/**
 * The one area the buttons above the composer open, framed like a detached composer notice: the
 * selected kind's name, a short note, its actions and a close button over its content.
 */
export function ComposerLocalArea({
  id,
  label,
  regionLabel,
  icon,
  note,
  actions,
  onClose,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly regionLabel: string;
  readonly icon: ReactNode;
  readonly note?: ReactNode;
  readonly actions?: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  // Menus and dialogs portal out of the area but bubble through it; their Escape is their own.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    onClose();
  };
  return (
    <ComposerBanner.Root
      id={id}
      role="region"
      aria-label={regionLabel}
      detached
      density="comfortable"
      data-composer-local-area
      tabIndex={-1}
      className="outline-none"
      onKeyDown={onKeyDown}
    >
      <ComposerBanner.Row layout="wrap-actions">
        <ComposerBanner.Icon className="h-(--composer-banner-icon-column) self-start">
          {icon}
        </ComposerBanner.Icon>
        <ComposerBanner.Content className="flex-wrap items-baseline gap-x-1.5">
          <span className="font-medium leading-7 sm:leading-6">{label}</span>
          {note}
        </ComposerBanner.Content>
        <ComposerBanner.Actions>
          {actions}
          <ComposerBanner.Dismiss aria-label={`Close ${label}`} onClick={onClose} />
        </ComposerBanner.Actions>
      </ComposerBanner.Row>
      <ComposerBanner.Children>{children}</ComposerBanner.Children>
    </ComposerBanner.Root>
  );
}
