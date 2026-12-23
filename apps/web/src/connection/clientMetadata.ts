import type {
  AuthClientMetadataDeviceType,
  AuthClientPresentationMetadata,
  ClientOs,
  DesktopBridge,
} from "@weave/contracts";
import { APP_BASE_NAME, APP_DISPLAY_NAME } from "~/branding";

// Servers store these labels on each session and older clients send them, so they stay as sent.
const DESKTOP_CLIENT_LABEL = "Weavewing Desktop";
const WEB_CLIENT_LABEL = "Weavewing Web";

/** A session's client label as this app shows it, naming its own desktop and web clients by brand. */
export function presentClientLabel(label: string): string {
  if (label === DESKTOP_CLIENT_LABEL) return `${APP_BASE_NAME} Desktop`;
  if (label === WEB_CLIENT_LABEL) return `${APP_BASE_NAME} Web`;
  return label;
}

export interface BrowserIdentity {
  readonly userAgent: string;
  readonly platform: string;
  readonly maxTouchPoints: number;
}

function clientOsFromElectronPlatform(platform: string | undefined): ClientOs {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    default:
      return platform ? "other" : "unknown";
  }
}

function isIpadosDesktopUserAgent(identity: BrowserIdentity): boolean {
  return (
    /macintosh/i.test(identity.userAgent) &&
    /mac/i.test(identity.platform) &&
    identity.maxTouchPoints > 1
  );
}

export function browserClientOs(identity: BrowserIdentity): ClientOs {
  const userAgent = identity.userAgent;
  if (userAgent.trim() === "") return "unknown";
  if (/iphone|ipad|ipod/i.test(userAgent) || isIpadosDesktopUserAgent(identity)) return "iOS";
  if (/android/i.test(userAgent)) return "Android";
  if (/cros/i.test(userAgent)) return "ChromeOS";
  if (/windows/i.test(userAgent)) return "Windows";
  if (/macintosh|mac os x/i.test(userAgent)) return "macOS";
  if (/linux|x11/i.test(userAgent)) return "Linux";
  return "other";
}

function browserFamily(userAgent: string): string {
  if (userAgent.trim() === "") return "unknown";
  if (/edg(?:e|a|ios)?\//i.test(userAgent)) return "Edge";
  if (/opr\/|opios\//i.test(userAgent)) return "Opera";
  if (/samsungbrowser\//i.test(userAgent)) return "Samsung Internet";
  if (/firefox\/|fxios\//i.test(userAgent)) return "Firefox";
  if (/chrome\/|crios\//i.test(userAgent)) return "Chrome";
  if (/safari\//i.test(userAgent)) return "Safari";
  return "other";
}

function browserDeviceType(identity: BrowserIdentity): AuthClientMetadataDeviceType {
  const userAgent = identity.userAgent;
  if (userAgent.trim() === "") return "unknown";
  if (
    /ipad|tablet|kindle|silk/i.test(userAgent) ||
    (/android/i.test(userAgent) && !/mobile/i.test(userAgent)) ||
    isIpadosDesktopUserAgent(identity)
  ) {
    return "tablet";
  }
  if (/iphone|ipod|android.+mobile|mobile/i.test(userAgent)) return "mobile";
  return "desktop";
}

export function currentBrowserIdentity(): BrowserIdentity {
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  };
}

/** Names this window so a person can tell it from the others a pairing link could open in. */
export function describeThisWindow(): string {
  if (window.desktopBridge !== undefined) return `the ${APP_DISPLAY_NAME} desktop app`;
  const identity = currentBrowserIdentity();
  if (/ Electron\//.test(identity.userAgent)) return `the browser inside the ${APP_BASE_NAME} app`;
  const browser = browserFamily(identity.userAgent);
  const os = browserClientOs(identity);
  const named = (value: string) => value !== "unknown" && value !== "other";
  return `${named(browser) ? browser : "this browser"}${named(os) ? ` on ${os}` : ""}`;
}

export function clientPresentationMetadata(input: {
  readonly appVersion: string;
  readonly hosted: boolean;
  readonly identity: BrowserIdentity;
  readonly desktopBridge: Pick<DesktopBridge, "getClientPlatform"> | undefined;
}): AuthClientPresentationMetadata {
  if (input.desktopBridge !== undefined) {
    return {
      label: DESKTOP_CLIENT_LABEL,
      deviceType: "desktop",
      os: clientOsFromElectronPlatform(input.desktopBridge.getClientPlatform()),
      surface: "desktop",
      ...(input.appVersion === "0.0.0" ? {} : { appVersion: input.appVersion }),
    };
  }

  return {
    label: WEB_CLIENT_LABEL,
    deviceType: browserDeviceType(input.identity),
    os: browserClientOs(input.identity),
    surface: "web",
    webDeployment: input.hosted ? "hosted" : "server",
    browser: browserFamily(input.identity.userAgent),
    ...(input.appVersion === "0.0.0" ? {} : { appVersion: input.appVersion }),
  };
}
