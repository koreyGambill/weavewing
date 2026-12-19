// @effect-diagnostics nodeBuiltinImport:off - Descriptor-relative opens prevent symlink races during recovery.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { GroupDocumentSource } from "@weave/contracts";

type ProjectSource = Extract<GroupDocumentSource, { kind: "project" }>;

export interface ExternalDocumentSource {
  readonly kind: "external";
  readonly id: string;
  readonly environmentId: ProjectSource["environmentId"];
  readonly projectId: ProjectSource["projectId"];
  readonly locator: {
    readonly path: string;
    readonly directoryDevice: string;
    readonly directoryInode: string;
  };
}

export function externalMarkdownPath(target: string) {
  return (
    target.length <= 4096 &&
    NodePath.posix.isAbsolute(target) &&
    /\.md$/i.test(target) &&
    !/[\\:\x00-\x1f]/.test(target) &&
    target
      .slice(1)
      .split("/")
      .every((part) => part.length > 0 && !/[. ]$/.test(part))
  );
}

const localFileSystems = new Set(
  Object.values({
    ext: 0xef53,
    xfs: 0x58465342,
    btrfs: 0x9123683e,
    tmpfs: 0x01021994,
    overlay: 0x794c7630,
    zfs: 0x2fc12fc1,
  }),
);

const descriptor = (handle: NodeFSP.FileHandle) => `/proc/self/fd/${handle.fd}`;

export async function readExternalMarkdown(
  locator: ExternalDocumentSource["locator"],
  limit: number,
) {
  if (!externalMarkdownPath(locator.path)) return undefined;
  const parts = locator.path.slice(1).split("/");
  const filename = parts.pop()!;
  const directoryFlags =
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | NodeFS.constants.O_NOFOLLOW;
  let directory = await NodeFSP.open("/", directoryFlags);
  try {
    for (const part of parts) {
      if (!localFileSystems.has((await NodeFSP.statfs(descriptor(directory))).type))
        return undefined;
      const child = await NodeFSP.open(`${descriptor(directory)}/${part}`, directoryFlags);
      const parent = directory;
      directory = child;
      await parent.close();
    }
    if (!localFileSystems.has((await NodeFSP.statfs(descriptor(directory))).type)) return undefined;
    const parent = await directory.stat({ bigint: true });
    if (
      String(parent.dev) !== locator.directoryDevice ||
      String(parent.ino) !== locator.directoryInode
    )
      return undefined;

    const file = await NodeFSP.open(
      `${descriptor(directory)}/${filename}`,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK | NodeFS.constants.O_NOFOLLOW,
    );
    try {
      if (
        (await NodeFSP.readlink(descriptor(file))) !== locator.path ||
        !localFileSystems.has((await NodeFSP.statfs(descriptor(file))).type)
      )
        return undefined;
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1) return undefined;
      if (stat.size > limit) return "oversized" as const;
      const data = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < data.length) {
        const { bytesRead } = await file.read(data, length, data.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > limit) return "oversized" as const;
      return { byteLength: length, contents: new TextDecoder().decode(data.subarray(0, length)) };
    } finally {
      await file.close();
    }
  } finally {
    await directory.close();
  }
}
