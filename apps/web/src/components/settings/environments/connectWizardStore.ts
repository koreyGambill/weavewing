import { create } from "zustand";

import type { PairingVia } from "../ConnectionsSettings.logic";

export type Kind = "device" | "computer";
export type How = "qr" | "link" | "address" | "ssh";

export interface WizardState {
  readonly open: boolean;
  readonly step: number;
  readonly kind: Kind | null;
  readonly how: How | null;
  /** Where a device will connect from; null lets the share panel pick a working route. */
  readonly via: PairingVia | null;
}

export const CLOSED: WizardState = { open: false, step: 0, kind: null, how: null, via: null };

export const useWizardStore = create<WizardState>(() => CLOSED);

/** The one name for pairing: the button, the wizard title, the palette command and the icon. */
export const PAIR_ACTION_LABEL = "Pair a device or add a computer";

/** A link from elsewhere in the app opens the wizard by landing on Environments with this hash. */
export const CONNECT_WIZARD_HASH = "connect-wizard";

/** The one way in: every entry point opens the wizard on its first step, with nothing chosen. */
export function openConnectWizard() {
  useWizardStore.setState({ ...CLOSED, open: true });
}
