import type { AssetResource, EnvironmentId } from "@t3tools/contracts";
import { fileBasename } from "@t3tools/shared/path";

import { useAssetUrlIssuer } from "~/assets/assetUrls";
import { useFilesystemReadAccess } from "~/state/filesystem";

import { downloadSignedAsset } from "../media/mediaContent";
import { toastManager } from "../ui/toast";

export function useFileDownload(environmentId: EnvironmentId | null) {
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  const issue = useAssetUrlIssuer(environmentId);
  if (!canReadFiles || environmentId === null) return null;
  return (cwd: string, filePath: string | Promise<string>) => {
    void (async () => {
      const path = await filePath;
      const resource: AssetResource = {
        _tag: "draft-workspace-file",
        cwd,
        path,
        disposition: "attachment",
      };
      const url = await issue(resource);
      if (!url) throw new Error("Reconnect to the environment and try again.");
      await downloadSignedAsset(url, fileBasename(path));
    })().catch((cause: unknown) =>
      toastManager.add({
        type: "error",
        title: "Could not download file",
        description: cause instanceof Error ? cause.message : "Please try again.",
      }),
    );
  };
}
