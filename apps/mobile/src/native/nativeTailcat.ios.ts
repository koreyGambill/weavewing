import { requireOptionalNativeModule } from "expo";

import type { NativeTailcatModule } from "../connection/tailcat-forwarder";

// A dev client built before this module shipped has none, and reports tailcat unavailable.
export const nativeTailcat = requireOptionalNativeModule<NativeTailcatModule>("WeaveTailcat");
