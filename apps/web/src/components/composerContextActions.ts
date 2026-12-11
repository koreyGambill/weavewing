import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@weave/contracts";
import { createContext, type MouseEvent } from "react";

import type { ComposerThreadTarget } from "../composerDraftStore";

export interface ComposerContextActions {
  environmentId: EnvironmentId | null;
  /** The thread whose questions the composer's answer chips read and edit. */
  threadRef?: ScopedThreadRef | undefined;
  /** The draft the chips sit in, which differs from `threadRef` while editing a queued message. */
  composerTarget?: ComposerThreadTarget | undefined;
  cwd?: string | undefined;
  projectId?: ProjectId | undefined;
  expandImage: (imageId: string) => void;
  expandVideo: (fileId: string) => void;
  openFile: (fileId: string) => void;
  openMention: (path: string) => void;
  openPullRequest: (event: MouseEvent<HTMLElement>, url: string) => void;
  /** Replaces a staged page answer's text; absent where the chip cannot be edited. */
  editPageAnswer?: ((contextId: string, text: string) => void) | undefined;
}

export const ComposerContextActionsContext = createContext<ComposerContextActions>({
  environmentId: null,
  expandImage: () => {},
  expandVideo: () => {},
  openFile: () => {},
  openMention: () => {},
  openPullRequest: () => {},
});
