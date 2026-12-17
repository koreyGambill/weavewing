import type { NativeTailcatModule } from "../connection/tailcat-forwarder";

// Only the iOS app links tailcat.
export const nativeTailcat: NativeTailcatModule | null = null;
