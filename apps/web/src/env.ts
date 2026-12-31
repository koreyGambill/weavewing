// Preload installs desktopBridge before web code runs, so module-load detection is reliable.
export const isElectron = typeof window !== "undefined" && window.desktopBridge !== undefined;

const isOn = (value: string | undefined) =>
  ["1", "true"].includes(value?.trim().toLowerCase() ?? "");

export const isSecretsFeatureEnabled = isOn(import.meta.env.WEAVE_FEATURE_SECRETS);
/** The page that makes profiles. The server keeps that shut on its own, whatever is built here. */
export const isProfilesPageEnabled = isOn(import.meta.env.WEAVE_FEATURE_PROFILES);
