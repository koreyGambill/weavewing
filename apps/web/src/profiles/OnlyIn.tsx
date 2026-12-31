import { onlyInLabel } from "./profiles.logic";

/** Why something on another computer cannot be chosen. Shows nothing when it can. */
export const OnlyIn = ({ profileName }: { profileName: string | null | undefined }) =>
  profileName == null ? null : (
    <span className="shrink-0 text-muted-foreground text-xs">{onlyInLabel(profileName)}</span>
  );
