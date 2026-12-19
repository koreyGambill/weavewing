// @effect-diagnostics nodeBuiltinImport:off - Recovery checks file identity across no-follow opens.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { GroupDocumentSource } from "@weave/contracts";
import { isNetworkPath } from "@weave/shared/path";
import { effectiveReadAccess } from "../provider/effectiveReadAccess.ts";

export function documentRecoverySandboxPolicy(sandboxPolicy: unknown, runtimeMode?: string) {
  return sandboxPolicy === undefined && runtimeMode === "full-access"
    ? { type: "dangerFullAccess" }
    : sandboxPolicy;
}

export function externalDocumentReadAccess(
  driver: string | undefined,
  platform: NodeJS.Platform,
  sandboxPolicy: unknown,
  runtimeMode?: string,
) {
  // Codex sends its sandbox policy on turn start. Other adapters may enforce additional read rules.
  if (driver !== "codex" || (platform !== "linux" && platform !== "darwin")) return undefined;
  const access = effectiveReadAccess(documentRecoverySandboxPolicy(sandboxPolicy, runtimeMode));
  if (access.kind === "unknown" || (platform === "darwin" && access.kind !== "full"))
    return undefined;
  return access;
}

export function canReadExternalDocumentPath(
  access: NonNullable<ReturnType<typeof externalDocumentReadAccess>>,
  target: string,
) {
  return (
    access.kind === "full" ||
    access.roots.some((root) => {
      const path = NodePath.posix;
      if (!path.isAbsolute(root) || isNetworkPath(root) || path.normalize(root) !== root)
        return false;
      const relative = path.relative(root, target);
      return relative !== ".." && !relative.startsWith("../") && !path.isAbsolute(relative);
    })
  );
}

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

export const externalDocumentIdentity = ({
  environmentId,
  projectId,
  locator,
}: Omit<ExternalDocumentSource, "kind" | "id">) =>
  JSON.stringify([
    environmentId,
    projectId,
    locator.path,
    locator.directoryDevice,
    locator.directoryInode,
  ]);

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

export async function supportsExternalMarkdownLocation(target: string, platform: NodeJS.Platform) {
  if (platform === "darwin") return true;
  if (platform !== "linux") return false;

  for (let current = target; ; current = NodePath.posix.dirname(current)) {
    if (!localFileSystems.has((await NodeFSP.statfs(current)).type)) return false;
    if (current === "/") return true;
  }
}

const descriptor = (handle: NodeFSP.FileHandle) => `/proc/self/fd/${handle.fd}`;

// A concurrent local writer can replace and restore ancestors between path checks.
export async function readCheckedExternalMarkdown(target: string, limit: number) {
  const before = await NodeFSP.lstat(target, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || (await NodeFSP.realpath(target)) !== target)
    return undefined;
  const file = await NodeFSP.open(
    target,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NONBLOCK | NodeFS.constants.O_NOFOLLOW,
  );
  try {
    const opened = await file.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino
    )
      return undefined;
    const result = opened.size > limit ? ("oversized" as const) : await readBounded(file, limit);
    const after = await NodeFSP.lstat(target, { bigint: true });
    if (
      !after.isFile() ||
      after.nlink !== 1n ||
      after.dev !== opened.dev ||
      after.ino !== opened.ino ||
      after.mtimeNs !== opened.mtimeNs ||
      after.ctimeNs !== opened.ctimeNs ||
      (await NodeFSP.realpath(target)) !== target
    )
      return undefined;
    return result;
  } finally {
    await file.close();
  }
}

async function readBounded(file: NodeFSP.FileHandle, limit: number) {
  const data = Buffer.alloc(limit + 1);
  let length = 0;
  while (length < data.length) {
    const { bytesRead } = await file.read(data, length, data.length - length, length);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  if (length > limit) return "oversized" as const;
  const bytes = data.subarray(0, length);
  const contents = new TextDecoder().decode(bytes);
  return { byteLength: length, contents, exact: Buffer.from(contents).equals(bytes) };
}

export const EXTERNAL_SNAPSHOT_BYTES = 32 * 1024;

export const externalDocumentRevision = (byteLength: number, text: string) =>
  "sha256:" +
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([byteLength, text]))
    .digest("hex");

export async function readExternalDocument(
  locator: ExternalDocumentSource["locator"],
  platform: NodeJS.Platform,
  limit: number,
) {
  if (!externalMarkdownPath(locator.path)) return undefined;
  if (platform === "linux") return readExternalMarkdown(locator, limit);
  if (platform !== "darwin") return undefined;

  const matchesDirectory = async () => {
    const directory = await NodeFSP.stat(NodePath.dirname(locator.path), { bigint: true });
    return (
      String(directory.dev) === locator.directoryDevice &&
      String(directory.ino) === locator.directoryInode
    );
  };
  if (!(await matchesDirectory())) return undefined;
  const file = await readCheckedExternalMarkdown(locator.path, limit);
  return (await matchesDirectory()) ? file : undefined;
}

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
      const stat = await file.stat({ bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n) return undefined;
      if (stat.size > limit) return "oversized" as const;
      const result = await readBounded(file, limit);
      const after = await file.stat({ bigint: true });
      if (
        after.mtimeNs !== stat.mtimeNs ||
        after.ctimeNs !== stat.ctimeNs ||
        (await NodeFSP.readlink(descriptor(file))) !== locator.path
      )
        return undefined;
      return result;
    } finally {
      await file.close();
    }
  } finally {
    await directory.close();
  }
}
