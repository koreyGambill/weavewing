import {
  threadRuntimeCanArchive,
  type ThreadRuntimeSummary,
} from "@weave/client-runtime/state/models";

export function threadCanArchive(runtime: ThreadRuntimeSummary | null | undefined): boolean {
  return threadRuntimeCanArchive(runtime);
}
