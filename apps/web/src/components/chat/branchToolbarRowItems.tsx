import { GitBranchIcon } from "lucide-react";

import { MenuItem, MenuItemDetail } from "../ui/menu";

/**
 * The branch item's row in ⋯, opening the branch picker. The picker renders its own resolved
 * label into `setValueElement`, so the row shows exactly what the picker would.
 */
export function ComposerRowBranchMenuRow({
  setValueElement,
  onOpen,
}: {
  setValueElement: (element: HTMLElement | null) => void;
  onOpen: () => void;
}) {
  return (
    <MenuItem onClick={onOpen}>
      <GitBranchIcon />
      <span ref={setValueElement} className="min-w-0 flex-1 truncate" />
      <MenuItemDetail>Branch</MenuItemDetail>
    </MenuItem>
  );
}
