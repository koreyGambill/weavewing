import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { expect, it } from "vite-plus/test";

// Upstream merges add Markdown surfaces; each must route remote media through the consent gate.
const sourceRoot = NodeURL.fileURLToPath(new URL("../..", import.meta.url));

function sourceFiles(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "native" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = sourceFiles(sourceRoot).map((path) => ({
  name: NodePath.relative(sourceRoot, path),
  source: NodeFS.readFileSync(path, "utf8"),
}));

function missing(applies: RegExp, required: ReadonlyArray<RegExp>, exempt: readonly string[] = []) {
  const matched = files.filter(
    ({ name, source }) => applies.test(source) && !exempt.includes(name),
  );
  expect(matched.length).toBeGreaterThan(0);
  return matched
    .filter(({ source }) => required.some((pattern) => !pattern.test(source)))
    .map(({ name }) => name);
}

// The untrusted renderer loads no media at all (EnrichedMarkdownText.untrusted.test.tsx), so a
// surface whose every Markdown element is unconditionally `untrusted` has nothing to hold.
function rendersOnlyUntrusted(source: string) {
  const elements = source.match(/<SelectableMarkdownText\b[\s\S]*?\/>/g) ?? [];
  return elements.length > 0 && elements.every((element) => /\suntrusted(?=[\s/>])/.test(element));
}

it("holds native Markdown images on every Markdown surface until consent", () => {
  const ungated = missing(/<SelectableMarkdownText\b/, [
    /useRemoteMediaImageSource\(/,
    /loadPendingRemoteMedia[(}]/,
  ]);
  expect(
    ungated.filter(
      (name) => !rendersOnlyUntrusted(files.find((file) => file.name === name)!.source),
    ),
  ).toEqual([]);
});

it("exempts only Markdown elements that are always untrusted", () => {
  expect(rendersOnlyUntrusted("<SelectableMarkdownText\n  untrusted\n  markdown={body}\n/>")).toBe(
    true,
  );
  expect(
    rendersOnlyUntrusted("<SelectableMarkdownText untrusted={isFeed} markdown={body} />"),
  ).toBe(false);
  expect(rendersOnlyUntrusted("<SelectableMarkdownText untrusted={false} markdown={body} />")).toBe(
    false,
  );
  expect(
    rendersOnlyUntrusted(
      "<SelectableMarkdownText untrusted markdown={a} />\n<SelectableMarkdownText markdown={b} />",
    ),
  ).toBe(false);
});

it("gates every directly rendered Markdown image and video", () => {
  expect(
    missing(
      /<ThreadMarkdownImageView\b|<ThreadMarkdownVideo\b/,
      [/<(PullRequest)?RemoteMediaGate\b/],
      ["features/threads/ThreadMarkdownImage.tsx"],
    ),
  ).toEqual([]);
});

it("filters held remote images out of every Markdown preview gallery", () => {
  expect(
    missing(
      /const \w+: FilePreviewItem\[\] =[\s\S]*(markdownImageSources|pullRequestImageSource)\(/,
      [/allowedRemoteMediaItems\(/],
    ),
  ).toEqual([]);
});

it("lets a thread's own rows load media only through the thread's consent environment", () => {
  for (const name of ["ThreadFeed.tsx", "InlineSideChat.tsx"]) {
    const { source } = files.find((file) => file.name === `features/threads/${name}`)!;
    expect(source, name).toMatch(/useThreadMediaEnvironment\(/);
    // The plain environment would load media itself in a thread that may only look.
    expect(source, name).not.toMatch(
      /<RemoteMediaGate[^>]*environmentId=\{(props\.)?environmentId\}/,
    );
    expect(source, name).not.toMatch(/useRemoteMediaImageSource\(\s*(props\.)?environmentId\b/);
  }
});
