// Imported first by main.ts, so every later module reads only WEAVE_* names.
import { applyLegacyEnvAliases } from "@weave/shared/legacyEnv";

applyLegacyEnvAliases(process.env);
