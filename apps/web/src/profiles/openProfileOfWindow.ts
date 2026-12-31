import type { EnvironmentId, ProfileId } from "@weave/contracts";

let open: { readonly environmentId: EnvironmentId; readonly id: ProfileId } | null = null;

/** Set with every switch. Kept apart from the atoms, whose own requests ask for it. */
export const setOpenProfileOfWindow = (next: typeof open) => void (open = next);

/** The profile open in this window, for a request to that computer; see `OPEN_PROFILE_HEADER`. */
export const openProfileOfWindow = (environmentId: EnvironmentId) =>
  open?.environmentId === environmentId ? open.id : null;
