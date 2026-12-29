import { parseDiffFromFile } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import { expect, it, vi } from "vite-plus/test";

import { TileAppearanceContext } from "../hooks/tileAppearance";
import { getThemeSnapshot, setAppearanceMode, useRenderedAppearance } from "../hooks/useTheme";
import { DIFF_THEME_NAMES, resolveDiffThemeName } from "../lib/diffRendering";
import { getStandardThemeColors } from "../themePalette";
import { act, render } from "../../test/render";
import ChatMarkdown from "./ChatMarkdown";
import { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";
import ReadOnlySourcePreview from "./files/ReadOnlySourcePreview";

function diff(name: string) {
  return {
    ...parseDiffFromFile(
      { name, contents: "const value = 1;\n" },
      { name, contents: "const value = 2;\n" },
    ),
    cacheKey: name,
  };
}

const plain = diff("plain.ts");
const themed = diff("themed.ts");
const second = diff("second.ts");
const later = diff("later.ts");
const darkAppearance = { scheme: "dark", colors: getStandardThemeColors("dark") } as const;

function DiffView({ file, dark = false }: { file: ReturnType<typeof diff>; dark?: boolean }) {
  return (
    <TileAppearanceContext value={dark ? darkAppearance : null}>
      <section data-diff-view={file.name}>
        <DiffWorkerPoolProvider>
          <Diff file={file} />
        </DiffWorkerPoolProvider>
      </section>
    </TileAppearanceContext>
  );
}

function Diff({ file }: { file: ReturnType<typeof diff> }) {
  const appearance = useRenderedAppearance();
  return (
    <FileDiff
      fileDiff={file}
      options={{ theme: resolveDiffThemeName(appearance), themeType: appearance }}
    />
  );
}

it("keeps a plain diff light and leaves the mixed worker unchanged when another diff mounts", async () => {
  using restore = new DisposableStack();
  const previous = getThemeSnapshot().appearanceMode;
  restore.defer(() => setAppearanceMode(previous));
  await act(() => setAppearanceMode("light"));

  const originalInitialize = WorkerPoolManager.prototype.initialize;
  let pool: WorkerPoolManager | undefined;
  const initialization = vi
    .spyOn(WorkerPoolManager.prototype, "initialize")
    .mockImplementation(function (this: WorkerPoolManager, ...args) {
      pool = this;
      return originalInitialize.apply(this, args);
    });
  restore.defer(() => initialization.mockRestore());

  const originalRead = WorkerPoolManager.prototype.getDiffRenderOptions;
  const copiedRead = vi.spyOn(WorkerPoolManager.prototype, "getDiffRenderOptions");
  copiedRead.mockImplementation(function (this: WorkerPoolManager) {
    const options = originalRead.call(this);
    return {
      ...options,
      theme: typeof options.theme === "string" ? options.theme : { ...options.theme },
    };
  });
  restore.defer(() => copiedRead.mockRestore());
  let resolveUpgrade!: () => void;
  const upgrade = new Promise<void>((resolve) => {
    resolveUpgrade = resolve;
  });
  const setRenderOptions = WorkerPoolManager.prototype.setRenderOptions;
  const updates = vi
    .spyOn(WorkerPoolManager.prototype, "setRenderOptions")
    .mockImplementationOnce(async function (this: WorkerPoolManager, options) {
      await upgrade;
      return setRenderOptions.call(this, options);
    });
  restore.defer(() => updates.mockRestore());
  restore.defer(resolveUpgrade);

  const views = (themedViews: readonly (typeof plain)[], previews = false) => (
    <>
      <DiffView file={plain} />
      {themedViews.map((file) => (
        <DiffView key={file.name} file={file} dark />
      ))}
      {previews && (
        <>
          <section data-file-preview className="flex h-32 flex-col">
            <ReadOnlySourcePreview name="preview.ts" text="const value = 2;\n" />
          </section>
          <section data-chat-code>
            <ChatMarkdown cwd={undefined} text={"~~~ts\nconst value = 2;\n~~~"} />
          </section>
        </>
      )}
    </>
  );
  await using screen = await render(views([]), { router: false });
  const prime = async (files: readonly (typeof plain)[]) => {
    await act(async () => {
      const worker = pool!;
      await worker.initialize();
      await Promise.all(files.map((file) => worker.primeDiffHighlightCache(file)));
    });
  };
  const host = (file: typeof plain) =>
    screen.container.querySelector<HTMLElement>(`[data-diff-view="${file.name}"] diffs-container`);
  const keyword = (file: typeof plain) => {
    const tokens = host(file)?.shadowRoot?.querySelectorAll<HTMLElement>("[data-line] span[style]");
    return Array.from(tokens ?? []).find((token) => token.textContent === "const");
  };
  await prime([plain]);
  await vi.waitFor(() => expect(keyword(plain)).toBeDefined());
  const initialColor = getComputedStyle(keyword(plain)!).color;
  expect(getComputedStyle(host(plain)!).colorScheme).toBe("light");

  await screen.rerender(views([themed, second]));
  expect(updates).toHaveBeenCalledTimes(1);
  expect(updates.mock.calls[0]?.[0].theme).toEqual(DIFF_THEME_NAMES);
  resolveUpgrade();
  await updates.mock.results[0]?.value;
  await prime([plain, themed, second]);
  await vi.waitFor(() => {
    expect(keyword(plain)?.style.getPropertyValue("--diffs-token-dark")).toBeTruthy();
    expect(keyword(themed)?.style.getPropertyValue("--diffs-token-dark")).toBeTruthy();
  });
  expect(getComputedStyle(keyword(plain)!).color).toBe(initialColor);
  expect(getComputedStyle(host(plain)!).colorScheme).toBe("light");
  expect(getComputedStyle(host(themed)!).colorScheme).toBe("dark");
  expect(getComputedStyle(keyword(themed)!).color).not.toBe(initialColor);

  await screen.rerender(views([themed, second, later]));
  await prime([later]);
  await vi.waitFor(() => expect(keyword(later)).toBeDefined());
  expect(updates).toHaveBeenCalledTimes(1);

  await screen.rerender(views([themed, second, later], true));
  const fileHost = () => screen.container.querySelector("[data-file-preview] diffs-container");
  const fileKeyword = () =>
    [...(fileHost()?.shadowRoot?.querySelectorAll("[data-line] span[style]") ?? [])].find(
      (token) => token.textContent === "const",
    );
  const chatKeyword = () =>
    screen.container.querySelector("[data-chat-code] .chat-markdown-shiki .line span");
  await vi.waitFor(() => {
    expect(fileKeyword()).toBeDefined();
    expect(chatKeyword()).not.toBeNull();
  });
  const plainDiff = host(plain)!;
  const colors = () =>
    [keyword(plain), fileKeyword(), chatKeyword()].map((node) =>
      node ? getComputedStyle(node).color : undefined,
    );
  const light = colors();
  await act(() => setAppearanceMode("dark"));
  await vi.waitFor(() => {
    expect(getComputedStyle(plainDiff).colorScheme).toBe("dark");
    expect(getComputedStyle(fileHost()!).colorScheme).toBe("dark");
    for (const [index, color] of colors().entries()) {
      expect(color).toBeDefined();
      expect(color).not.toBe(light[index]);
    }
  });
  await act(() => setAppearanceMode("light"));
  await vi.waitFor(() => {
    expect(getComputedStyle(plainDiff).colorScheme).toBe("light");
    expect(getComputedStyle(fileHost()!).colorScheme).toBe("light");
    expect(colors()).toEqual(light);
    expect(getComputedStyle(host(themed)!).colorScheme).toBe("dark");
  });
  expect(host(plain)).toBe(plainDiff);
  expect(updates).toHaveBeenCalledTimes(1);
});
