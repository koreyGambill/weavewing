import { createContext, useContext, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { observeResize } from "../lib/observeResize";

export const WorkspaceTitlebarHost = createContext<HTMLElement | null>(null);
/** The thread sidebar footer, where the routed thread's workspace menu sits. */
export const WorkspaceStripControlsHost = createContext<HTMLElement | null>(null);
/** False while a maximized side panel covers the workspace behind it, so views there stop polling. */
export const WorkspaceContentVisible = createContext(true);

/** True inside a conversation that another thread is replacing; its portaled controls go inert too. */
export const OutgoingConversation = createContext(false);

export function WorkspaceStripControls({ children }: { children: ReactNode }) {
  const host = useContext(WorkspaceStripControlsHost);
  const outgoing = useContext(OutgoingConversation);
  return host
    ? createPortal(
        <div className="contents" inert={outgoing}>
          {children}
        </div>,
        host,
      )
    : null;
}

export function WorkspaceTitlebar({ children }: { children: ReactNode }) {
  const sourceId = useId();
  const host = useContext(WorkspaceTitlebarHost);
  const outgoing = useContext(OutgoingConversation);
  const [bounds, setBounds] = useState({ left: 0, width: 0 });
  const [measure] = useState(() => (node: HTMLDivElement | null) => {
    if (!node) return;
    const update = () => {
      const layout = node.closest("[data-tool-sidebar-layout]");
      const left = node.getBoundingClientRect().left - (layout?.getBoundingClientRect().left ?? 0);
      setBounds({ left, width: node.clientWidth });
    };
    update();
    return observeResize(node, update);
  });

  if (!host) return children;

  // Keep panel geometry in place while the titlebar paints outside clipped page containers.
  return (
    <>
      <div
        id={sourceId}
        ref={measure}
        data-workspace-titlebar-placeholder
        className="mb-(--urgent-alert-row) h-[var(--workspace-topbar-height)] shrink-0"
      />
      {createPortal(
        <div
          data-workspace-focus-owner={sourceId}
          className="absolute top-0"
          style={bounds}
          inert={outgoing}
        >
          {children}
        </div>,
        host,
      )}
    </>
  );
}
