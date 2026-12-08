import Constants from "expo-constants";

/** Origin of the hosted web app that copied thread links open; null when none is configured. */
export function resolveHostedAppUrl(extra: unknown = Constants.expoConfig?.extra): string | null {
  const hostedApp: unknown =
    typeof extra === "object" && extra !== null ? Reflect.get(extra, "hostedApp") : undefined;
  const value: unknown =
    typeof hostedApp === "object" && hostedApp !== null ? Reflect.get(hostedApp, "url") : undefined;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}
