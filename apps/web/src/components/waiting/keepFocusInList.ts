/**
 * Remember the position before submitting. A shell update can remove the row before the
 * command returns, and the user may have moved focus elsewhere while the command ran.
 */
export function keepFocusInList(from: HTMLElement) {
  const row = from.closest<HTMLElement>("[data-waiting-row]");
  const list = row?.closest<HTMLElement>('[role="group"]');
  if (!row || !list) return;
  const rows = () => [...list.querySelectorAll<HTMLElement>("[data-waiting-row]")];
  const index = rows().indexOf(row);
  return () => {
    if (
      !list.isConnected ||
      (document.activeElement !== document.body && document.activeElement !== from)
    )
      return;
    const current = rows();
    const next = current[index] === row ? index + 1 : index;
    const target =
      current[next]?.querySelector<HTMLElement>("button:enabled") ??
      current[index - 1]?.querySelector<HTMLElement>("button:enabled") ??
      list;
    target.focus({ preventScroll: true });
  };
}
