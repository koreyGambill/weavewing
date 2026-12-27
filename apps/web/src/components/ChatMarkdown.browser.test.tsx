import { MISSING_FILE_ACCESS_MESSAGE } from "@weave/client-runtime/state/assets";
import { artifactHtmlDocument, EnvironmentId, ThreadId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import "../index.css";

import { filesystemEnvironment } from "../state/filesystem";
import { useRightPanelStore } from "../rightPanelStore";
import {
  CHAT_USER_MARKDOWN_REMARK_PLUGINS,
  remarkEnableOrderedListNumbers,
} from "@weave/shared/markdownPipeline";
import { setMarkdownTaskChecked } from "@weave/shared/markdownTaskList";
import { HostImageUrlContext } from "./chat/hostImageUrl";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { resolveAssistantCitationRange } from "~/lib/assistantTextSelection";
import { markdownQuoteSelector } from "~/lib/markdownQuoteSelector";

const { workspaceSearch, filesystemMetadata, filesystemBrowse } = vi.hoisted(() => ({
  workspaceSearch: vi.fn(),
  filesystemMetadata: vi.fn(),
  filesystemBrowse: vi.fn(),
}));
const parsedSources = vi.hoisted(() => [] as string[]);
vi.mock(import("mdast-util-from-markdown"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    fromMarkdown: ((source: string, ...rest: never[]) => {
      parsedSources.push(String(source));
      return (actual.fromMarkdown as (...args: unknown[]) => unknown)(source, ...rest);
    }) as typeof actual.fromMarkdown,
  };
});

vi.mock(import("../state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: ((family: unknown) =>
    family === filesystemEnvironment.getMetadata
      ? filesystemMetadata
      : family === filesystemEnvironment.browse
        ? filesystemBrowse
        : workspaceSearch) as never,
}));

// Atoms derived from the server config run in the real registry over a missing config.
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  const modelsConfig = Atom.make({
    environment: { platform: { os: "darwin" } },
    availableEditors: [],
    settings: { providerInstances: {} },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-6.1", name: "GPT-6.1", isCustom: false, capabilities: {} }],
      },
    ],
  });
  const automaticMediaConfig = Atom.make({
    environment: { platform: { os: "linux" } },
    availableEditors: [],
    settings: { providerInstances: {}, autoLoadRemoteMedia: true },
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((environmentId: string) =>
        environmentId === "models"
          ? modelsConfig
          : environmentId === "automatic-media"
            ? automaticMediaConfig
            : noConfig) as never,
    },
  };
});
vi.mock(import("../state/session"), async (original) => {
  const { AuthStandardClientScopes } = await import("@weave/contracts");
  const granted = new Set<string>(AuthStandardClientScopes);
  const hasScope = (environmentId: unknown, scope: string) =>
    environmentId !== null && granted.has(scope);
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
const deniedEnvironmentId = vi.hoisted(() => "denied-environment");
vi.mock(import("../state/filesystem"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useFilesystemReadAccess: ((environmentId: EnvironmentId | null) =>
      environmentId === deniedEnvironmentId
        ? { canReadFiles: false, isPending: false, error: null }
        : actual.useFilesystemReadAccess(environmentId)) as never,
  };
});
vi.mock(import("../remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
const { renderDiagram } = vi.hoisted(() => ({
  renderDiagram: vi.fn<(source: string) => Promise<string> | undefined>(),
}));
// Control rendering latency without running Mermaid layout.
vi.mock(import("./chat/MermaidDiagram"), async (original) => {
  const { use } = await import("react");
  return {
    ...(await original()),
    MermaidDiagram: ({ source }: { source: string }) => {
      const pending = renderDiagram(source);
      return <svg role="img" aria-label={pending ? use(pending) : "Diagram"} />;
    },
  };
});

const appearance = vi.hoisted(() => ({
  value: "light" as "light" | "dark",
  listeners: new Set<() => void>(),
}));
vi.mock(import("../hooks/useTheme"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    appearance.listeners.add(listener);
    return () => appearance.listeners.delete(listener);
  };
  return {
    ...(await original()),
    useRenderedAppearance: () => useSyncExternalStore(subscribe, () => appearance.value),
  };
});

const settingsOverrides = vi.hoisted(() => ({ mathRenderingEnabled: false }));
vi.mock(import("../hooks/useSettings"), async (original) => {
  const actual = await original();
  type Settings = ReturnType<typeof actual.getClientSettings>;
  function useClientSettings<T = Settings>(select?: (settings: Settings) => T): T {
    const settings = { ...actual.getClientSettings(), ...settingsOverrides };
    return select ? select(settings) : (settings as T);
  }
  return { ...actual, useClientSettings };
});

import ChatMarkdown from "./ChatMarkdown";
import { chatMarkdownClipboardPayload } from "../markdown-clipboard";
import { AudioPreview } from "./files/AudioPreview";

it("keeps compact audio playback loaded across signed URL renewals", async () => {
  const original =
    "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
  const renewed = `${original}#renewed`;
  const preview = (src: string, revision = "clip-v1") => (
    <AudioPreview compact name="clip.wav" src={src} revision={revision} />
  );
  await using screen = await render(preview(original));
  const audio = screen.container.querySelector("audio")!;
  await act(() => {
    audio.dispatchEvent(new Event("loadedmetadata"));
    audio.dispatchEvent(new Event("play"));
  });
  await screen.rerender(preview(renewed));
  expect(screen.container.querySelector("audio")).toBe(audio);
  expect(audio.getAttribute("src")).toBe(original);
  await expect.element(screen.getByRole("button", { name: "Pause clip.wav" })).toBeEnabled();
  await screen.rerender(preview(renewed, "clip-v2"));
  expect(screen.container.querySelector("audio")).not.toBe(audio);
  expect(screen.container.querySelector("audio")?.getAttribute("src")).toBe(renewed);
});

function setup() {
  appearance.value = "light";
  parsedSources.length = 0;
  settingsOverrides.mathRenderingEnabled = false;
  renderDiagram.mockReset();
  workspaceSearch.mockReset().mockResolvedValue(AsyncResult.success({ entries: [] }));
  filesystemMetadata.mockReset().mockResolvedValue(AsyncResult.success({ entries: [null] }));
  filesystemBrowse
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ parentPath: "/", entries: [] }));
}

it("keeps display math with a blank line together while streaming", async () => {
  setup();
  settingsOverrides.mathRenderingEnabled = true;
  const math = "\\[\nx + 1\n\ny + 2\n\\]";
  const message = `Before the formula.\n\n${math}\n\nAfter.`;
  await using screen = await renderText("Before the formula.", { isStreaming: true });
  await screen.rerender(<ChatMarkdown text={message} cwd="/tmp/project" isStreaming />);
  await expect.element(screen.getByText("After.", { exact: true })).toBeVisible();
  const formula = screen.container.querySelector("[data-markdown-math=display]");
  expect(formula?.getAttribute("data-markdown-copy")).toContain("x + 1\n\ny + 2");
});

function renderText(text: string, props: Partial<Parameters<typeof ChatMarkdown>[0]> = {}) {
  return render(<ChatMarkdown cwd="/tmp/project" text={text} {...props} />);
}

it.each([
  ["markdown", "# Fence heading", "Fence heading"],
  [
    "html",
    '<h2>Fence heading</h2><script>document.body.dataset.ran = "yes"</script>' +
      '<link rel="preconnect" href="https://example.invalid"><a href="https://example.invalid"><span>Offsite</span></a>' +
      '<meta name="blocked" content="yes"><form><input></form>',
    "Fence heading",
  ],
  [
    "svg",
    '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="30"><text y="20">Fence heading</text></svg>',
    "Fence heading",
  ],
])("toggles a %s fence between source and preview", async (language, source, heading) => {
  setup();
  const props = { previewCodeFences: true };
  await using screen = await renderText(["```" + language, source, "```"].join("\n"), props);
  const preview = screen.getByRole("button", { name: "Show preview" });
  await expect.element(preview).toBeVisible();
  await preview.click();
  if (language === "markdown") {
    await expect.element(screen.getByRole("heading", { name: heading })).toBeVisible();
  } else {
    const frame = screen.container.querySelector("iframe")!;
    expect(frame).toHaveAttribute("title", `${language.toUpperCase()} preview`);
    expect(frame.sandbox.contains("allow-scripts")).toBe(false);
    const previewDocument = document.createElement("template");
    previewDocument.innerHTML = frame.srcdoc;
    expect(
      previewDocument.content.querySelector(language === "html" ? "h2" : "svg text"),
    ).toHaveTextContent(heading);
    expect(
      previewDocument.content.querySelector("script, a[href], link, meta[name=blocked], form"),
    ).toBeNull();
    const policy = 'meta[http-equiv="Content-Security-Policy"]';
    const sharedDocument = new DOMParser().parseFromString(
      artifactHtmlDocument("", "light"),
      "text/html",
    );
    expect(previewDocument.content.querySelector(policy)?.getAttribute("content")).toBe(
      sharedDocument.querySelector(policy)?.getAttribute("content"),
    );
  }
  await screen.getByRole("button", { name: "Show source" }).click();
  await expect.element(preview).toBeVisible();
});

it("fits short markup and caps tall or viewport-height markup at 320 pixels", async () => {
  setup();
  const text = ["<p>Short</p>", '<div style="height:200vh">Tall</div>']
    .map((code) => ["```html", code, "```"].join("\n"))
    .join("\n\n");
  await using screen = await renderText(text, { previewCodeFences: true });
  const controls = screen.getByRole("button", { name: "Show preview" });
  await controls.first().click();
  await controls.first().click();
  await vi.waitFor(() => {
    const [short, tall] = screen.container.querySelectorAll("iframe");
    expect(short?.parentElement?.clientHeight).toBeGreaterThan(0);
    expect(short?.parentElement?.clientHeight).toBeLessThan(120);
    expect(short?.clientHeight).toBe(320);
    expect(tall?.parentElement?.clientHeight).toBe(320);
  });
});

function buttonsLabelled(container: HTMLElement, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.getAttribute("aria-label") === label,
  );
}

const SOURCE_NUMBER_PLUGINS = [remarkEnableOrderedListNumbers];

it("keeps decimal markers in nested user lists while documents keep their counter styles", async () => {
  setup();
  const text = "1. Outer\n   1. Nested\n   7. Skipped\n      1. Deeper\n      4. Fourth";
  await using screen = await render(
    <div className="grid grid-cols-2 gap-8 p-8">
      <section>
        <h2>User message</h2>
        <ChatMarkdown
          cwd={undefined}
          text={text}
          className="user-message-markdown"
          extraRemarkPlugins={SOURCE_NUMBER_PLUGINS}
        />
      </section>
      <section>
        <h2>Markdown preview</h2>
        <ChatMarkdown cwd={undefined} text={text} />
      </section>
    </div>,
  );
  await expect.element(screen.getByText("User message", { exact: true })).toBeVisible();
  const [message, preview] = screen.container.querySelectorAll(".chat-markdown");
  expect(
    [...message!.querySelectorAll("ol")].map((list) => getComputedStyle(list).listStyleType),
  ).toEqual(["decimal", "decimal", "decimal"]);
  expect(
    [...preview!.querySelectorAll("ol")].map((list) => getComputedStyle(list).listStyleType),
  ).toEqual(["decimal", "lower-alpha", "lower-roman"]);
});

it("keeps user message indentation visible and out of text selection", async () => {
  setup();
  await using screen = await renderText("first line\n  second line", {
    lineBreaks: true,
    parseRawHtml: false,
    className: "user-message-markdown",
    extraRemarkPlugins: CHAT_USER_MARKDOWN_REMARK_PLUGINS,
  });
  const indentation = screen.container.querySelector<HTMLElement>("[data-leading-whitespace]")!;
  const range = document.createRange();
  range.selectNodeContents(indentation);

  expect(range.getBoundingClientRect().width).toBeGreaterThan(0);
  expect(getComputedStyle(indentation).userSelect).toBe("none");
});

it("shows unavailable audio when a workspace embed has no thread", async () => {
  setup();
  await using screen = await renderText("![recording](clip.wav)");
  expect(screen.container.textContent).toContain("Audio unavailable");
  expect(screen.container.textContent).not.toContain("Loading audio");
  expect(screen.container.querySelector("audio")).toBeNull();
});

it("loads a host image through the page's own route when there is no environment", async () => {
  setup();
  const pixel =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const hostImageUrl = vi.fn((_path: string) => pixel);
  await using screen = await render(
    <HostImageUrlContext value={hostImageUrl}>
      <ChatMarkdown cwd={undefined} text="![Shot](</work/my shot.png>)" />
    </HostImageUrlContext>,
  );
  await expect.element(screen.getByAltText("Shot")).toHaveAttribute("src", pixel);
  expect(new Set(hostImageUrl.mock.calls.map(([path]) => path))).toEqual(
    new Set(["/work/my shot.png"]),
  );
});

it("loads the <picture> source for the current theme through the image route", async () => {
  setup();
  const pixel =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const hostImageUrl = (path: string) => `${pixel}#${path}`;
  await using screen = await render(
    <HostImageUrlContext value={hostImageUrl}>
      <ChatMarkdown
        cwd={undefined}
        text={
          '<picture><source media="(prefers-color-scheme: dark)" srcset="/work/dark.png"><img src="/work/light.png" alt="Shot"></picture>'
        }
      />
    </HostImageUrlContext>,
  );
  await expect
    .element(screen.getByAltText("Shot"))
    .toHaveAttribute("src", `${pixel}#/work/light.png`);

  await act(() => {
    appearance.value = "dark";
    for (const listener of appearance.listeners) listener();
  });
  await expect
    .element(screen.getByAltText("Shot"))
    .toHaveAttribute("src", `${pixel}#/work/dark.png`);
});

it("sizes a raw HTML image by width and height written with px units", async () => {
  setup();
  const largeImage = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>',
  )}`;
  await using screen = await render(
    <HostImageUrlContext value={() => largeImage}>
      <ChatMarkdown
        cwd={undefined}
        parseRawHtml
        text={
          '### PR Review in progress <img src="/work/spinner.gif" alt="spinner" width="14px" height="7px" />'
        }
      />
    </HostImageUrlContext>,
  );
  const image = screen.getByAltText("spinner");
  await expect.element(image).toHaveAttribute("src", largeImage);
  const element = image.element() as HTMLImageElement;
  await element.decode();
  const { width, height } = element.getBoundingClientRect();
  expect({ width, height }).toEqual({ width: 14, height: 7 });
});

it("reuses the parse of a streaming reply's finished blocks when it remounts", async () => {
  setup();
  const message = (
    <ChatMarkdown cwd="/tmp/project" text={"Finished block\n\nStill growing"} isStreaming />
  );
  {
    await using first = await render(
      <ChatMarkdown cwd="/tmp/project" text={"Finished block\n\n"} isStreaming />,
    );
    await first.rerender(message);
  }
  await using screen = await render(message);
  await expect.element(screen.getByText("Still growing")).toBeVisible();
  expect(parsedSources.filter((source) => source.includes("Finished block"))).toHaveLength(1);
});

it("reuses the parse of a remounted message that has stable extra plugins", async () => {
  setup();
  const parsed = vi.fn();
  const countingPlugins = [() => () => void parsed()];
  const message = (
    <ChatMarkdown cwd="/tmp/project" text="Cached text" extraRemarkPlugins={countingPlugins} />
  );
  {
    await using first = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text="Cached text"
        extraRemarkPlugins={countingPlugins}
        isStreaming
      />,
    );
    await first.rerender(message);
  }
  await using screen = await render(message);
  await expect.element(screen.getByText("Cached text")).toBeVisible();
  expect(parsed).toHaveBeenCalledTimes(1);
  const changed = vi.fn();
  await screen.rerender(
    <ChatMarkdown
      cwd="/tmp/project"
      text="Cached text"
      extraRemarkPlugins={[() => () => void changed()]}
    />,
  );
  expect(changed).toHaveBeenCalledTimes(1);
});

it("highlights a code block's own source when an earlier block of the same length was cached", async () => {
  setup();
  const highlightedText = (container: HTMLElement) =>
    container.querySelector(".chat-markdown-shiki")?.textContent?.trim();
  // These two lines share a 32-bit FNV-1a hash and a length.
  const first = 'const commitSha = "f36a6d8fe0aa";';
  const second = 'const commitSha = "cb06f8d135b3";';
  // The block suspends until the shared highlighter loads, which can outlast vi.waitFor on a busy runner.
  await getSyntaxHighlighterPromise("ts");
  {
    await using screen = await renderText(`\`\`\`ts\n${first}\n\`\`\``);
    // The first highlight boots Shiki, which outlasts waitFor's default on a loaded machine.
    await vi.waitFor(() => expect(highlightedText(screen.container)).toBe(first), {
      timeout: 10_000,
    });
  }
  await using screen = await renderText(`\`\`\`ts\n${second}\n\`\`\``);
  await vi.waitFor(() => expect(highlightedText(screen.container)).toBe(second));
});

describe("ChatMarkdown favicon privacy", () => {
  it("marks links with bundled icons and never loads a favicon", async () => {
    setup();
    const markdown = (url: string) => <ChatMarkdown cwd="/tmp/project" text={`[Link](${url})`} />;
    await using screen = await render(markdown("https://example.com"));
    const { container, rerender } = screen;
    for (const url of ["https://example.com", "http://localhost:3000", "https://github.com/a/b"]) {
      await rerender(markdown(url));
      expect(container.querySelectorAll("img")).toHaveLength(0);
      expect(container.querySelector("a svg")).not.toBeNull();
    }
  });
});

describe("ChatMarkdown remote media", () => {
  it("loads a remote image only after a click on its own placeholder", async () => {
    setup();
    const first = "https://cdn.example.com/a.png?q=secret";
    await using screen = await renderText(`![one](${first}) ![two](//other.example.org/b.png)`);
    const images = () => [...screen.container.querySelectorAll("img")].map((image) => image.src);
    const second = page.getByRole("button", { name: "Load image from other.example.org" });
    await expect.element(second).toBeInTheDocument();
    expect(images()).toEqual([]);
    await userEvent.click(page.getByRole("button", { name: "Load image from cdn.example.com" }));
    // The host does not resolve, so the requested image may already have fallen back.
    await vi.waitFor(() =>
      expect(
        images().includes(first) ||
          screen.container.textContent?.includes("Image unavailable · one"),
      ).toBe(true),
    );
    await expect.element(second).toBeInTheDocument();
    expect(images().filter((src) => src.includes("other.example.org"))).toEqual([]);
    await screen.rerender(
      <ChatMarkdown
        cwd="/tmp/project"
        environmentId={EnvironmentId.make("automatic-media")}
        text="![automatic](https://automatic.example/image.png)"
      />,
    );
    await vi.waitFor(() =>
      expect(
        images().some((src) => src.includes("automatic.example")) ||
          screen.container.textContent?.includes("Image unavailable · automatic"),
      ).toBe(true),
    );
    await screen.rerender(
      <ChatMarkdown
        cwd={undefined}
        environmentId={EnvironmentId.make("automatic-media")}
        text="![automatic](https://automatic.example/image.png)"
        untrustedContent
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Load image from automatic.example" }))
      .toBeInTheDocument();
    await screen.rerender(
      <ChatMarkdown
        cwd="/tmp/project"
        environmentId={EnvironmentId.make("manual-media")}
        text="![automatic](https://automatic.example/image.png)"
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Load image from automatic.example" }))
      .toBeInTheDocument();
  });
});

describe("ChatMarkdown external link labels", () => {
  it("keeps a leading emoji whole", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown cwd="/tmp/project" text="[😀 Read the documentation](https://example.com)" />,
    );
    await vi.waitFor(() => {
      const link = screen.container.querySelector("a");
      expect(link?.textContent).toContain("😀 Read");
      const walker = document.createTreeWalker(link!, NodeFilter.SHOW_TEXT);
      const textNodes: string[] = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode.nodeValue ?? "");
      expect(textNodes.filter((node) => /\p{Surrogate}/u.test(node))).toEqual([]);
    });
  });
});

describe("ChatMarkdown streaming", () => {
  it("runs only a complete single-line shell block after a click", async () => {
    setup();
    const onRunShellCommand = vi.fn();
    const message = (text: string, isStreaming = false) => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        isStreaming={isStreaming}
        onRunShellCommand={onRunShellCommand}
      />
    );
    await using screen = await render(message("```bash\necho hello\n```", true));
    const { container, rerender } = screen;
    const runButtons = () => buttonsLabelled(container, "Run in terminal");
    expect(runButtons()).toHaveLength(0);

    await rerender(message("```bash\necho hello\n```"));
    await act(async () => runButtons()[0]!.click());
    expect(onRunShellCommand).toHaveBeenCalledExactlyOnceWith("echo hello");

    for (const text of [
      "~~~bash\necho tilde\n~~~",
      "> ```bash\n> echo quote\n> ```",
      "````bash\necho four\n````",
      "- Command\n\n  ```bash\n  echo list\n  ```",
      "```bash\r\necho crlf\r\n```\r",
    ]) {
      await rerender(message(text));
      expect(runButtons()).toHaveLength(1);
    }

    for (const text of [
      "```bash\necho one\necho two\n```",
      "```typescript\necho hello\n```",
      "```bash\n\n```",
      "```bash\necho hello\n\n```",
      "```bash\necho hello\\\n```",
      "```bash\necho safe \u202e#\n```",
      "```bash\necho incomplete",
      "~~~bash\necho incomplete",
      "````bash\necho incomplete\n```",
      '<pre><code class="language-bash">echo html</code></pre>',
    ]) {
      await rerender(message(text));
      expect(runButtons()).toHaveLength(0);
    }
  });

  it("edits the current task text and marker after reusing a renderer", async () => {
    setup();
    let editedText: string | undefined;
    let rerender: (next: ReactElement) => Promise<void> = async () => {};
    const message = (text: string): ReactElement => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        onTaskListChange={({ markerOffset, checked }) => {
          editedText = setMarkdownTaskChecked(text, markerOffset, checked);
          void rerender(message(editedText));
        }}
      />
    );
    await using rendered = await render(message("- [ ] First\n- [ ] Second"));
    rerender = rendered.rerender;
    const { container } = rendered;
    const checkboxes = () => container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const original = checkboxes()[1]!;
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]).toBe(original);

    await act(async () => original.click());
    expect(editedText).toBe("- [ ] A longer first task\n- [x] Second");
    await vi.waitFor(() => expect(checkboxes()[1]!.checked).toBe(true));
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]).toBe(original);
    expect(checkboxes()[1]!.checked).toBe(false);
  });

  it.each([
    ["read-only", undefined],
    ["editable", () => {}],
  ])(
    "unchecks the remaining %s task when the checked row above it is removed",
    async (_, onTaskListChange) => {
      setup();
      const message = (text: string) => (
        <ChatMarkdown cwd="/tmp/project" text={text} onTaskListChange={onTaskListChange} />
      );
      await using screen = await render(message("- [x] Completed item\n- [ ] Pending item"));
      await screen.rerender(message("- [ ] Pending item"));
      const checkboxes =
        screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
      expect(checkboxes).toHaveLength(1);
      expect(checkboxes[0]!.checked).toBe(false);
    },
  );
});

describe("ChatMarkdown relative file links", () => {
  const threadRef = {
    environmentId: EnvironmentId.make("workspace"),
    threadId: ThreadId.make("thread"),
  };
  const chip = (container: HTMLElement) =>
    container.querySelector<HTMLAnchorElement>(".chat-markdown-file-link")!;
  const metadata = (kind: "file" | "directory" | null) =>
    AsyncResult.success({ entries: [kind === null ? null : { kind }] });

  it("opens a sandbox file link from its chip", async () => {
    setup();
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});
    await using screen = await renderText("[a.ts](sandbox:/tmp/project/a.ts)", { threadRef });

    await expect
      .element(screen.getByRole("link", { name: "a.ts" }))
      .toHaveAttribute("href", "/tmp/project/a.ts");
    await act(async () => chip(screen.container).click());
    expect(openFile).toHaveBeenCalledExactlyOnceWith(
      threadRef,
      "a.ts",
      expect.anything(),
      "tile-2",
    );
  });

  it("shows the absolute path only after the tooltip's read finds a file there", async () => {
    setup();
    filesystemMetadata.mockResolvedValueOnce(metadata("file"));
    await using screen = await renderText("[Notes](notes/a.md#L4-L8)", {
      cwd: "/school",
      threadRef,
    });
    expect(chip(screen.container).getAttribute("href")).toBe("notes/a.md#L4-L8");
    expect(filesystemMetadata).not.toHaveBeenCalled();

    await userEvent.hover(chip(screen.container));
    await expect.element(page.getByText("/school/notes/a.md#L4-L8")).toBeVisible();
    expect(chip(screen.container).getAttribute("href")).toBe("/school/notes/a.md#L4-L8");
  });

  it("sizes the tooltip from the hover's own read", async () => {
    setup();
    filesystemMetadata.mockResolvedValueOnce(
      AsyncResult.success({ entries: [{ kind: "file", byteLength: 2048 }] }),
    );
    await using screen = await renderText("[Notes](notes/a.md)", { cwd: "/school", threadRef });
    await userEvent.hover(chip(screen.container));
    await expect.element(page.getByText(/\/school\/notes\/a\.md · 2 KB/)).toBeVisible();
    expect(filesystemMetadata).toHaveBeenCalledOnce();
  });

  it("keeps the link as written when the path is a folder", async () => {
    setup();
    filesystemMetadata.mockResolvedValueOnce(metadata("directory"));
    await using screen = await renderText("[Notes](notes/a.md#L4-L8)", {
      cwd: "/school",
      threadRef,
    });
    await userEvent.hover(chip(screen.container));
    await vi.waitFor(() => expect(filesystemMetadata).toHaveBeenCalledOnce());
    await expect.element(page.getByText("notes/a.md#L4-L8")).toBeVisible();
    expect(chip(screen.container).getAttribute("href")).toBe("notes/a.md#L4-L8");
  });

  it("drops a read that finishes after its link changed, even when the link changes back", async () => {
    setup();
    let finish: () => void = () => {
      throw new Error("Read not started");
    };
    filesystemMetadata.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(metadata("file"));
      }),
    );
    const text = "[Notes](notes/a.md)";
    await using screen = await renderText(text, { cwd: "/school", threadRef });
    await userEvent.hover(chip(screen.container));
    await vi.waitFor(() => expect(filesystemMetadata).toHaveBeenCalledOnce());
    await screen.rerender(
      <ChatMarkdown cwd="/school" text="[Notes](notes/b.md)" threadRef={threadRef} />,
    );
    await screen.rerender(<ChatMarkdown cwd="/school" text={text} threadRef={threadRef} />);
    await act(async () => finish());
    expect(chip(screen.container).getAttribute("href")).toBe("notes/a.md");
  });

  it("opens the link where it points on click and checks it, without a hover first", async () => {
    setup();
    filesystemMetadata.mockResolvedValueOnce(metadata("file"));
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});
    await using screen = await renderText("[Notes](physics/notes/a.md#L4-L8)", {
      cwd: "/school",
      threadRef,
    });
    await act(async () => chip(screen.container).click());
    expect(openFile).toHaveBeenCalledExactlyOnceWith(
      threadRef,
      "physics/notes/a.md",
      expect.objectContaining({ line: 4, endLine: 8 }),
      "tile-2",
    );
    expect(filesystemMetadata).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ input: { paths: ["/school/physics/notes/a.md"] } }),
    );
    expect(workspaceSearch).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(chip(screen.container).getAttribute("href")).toBe("/school/physics/notes/a.md#L4-L8"),
    );
  });

  it("shows an absolute link exactly as written", async () => {
    setup();
    await using screen = await renderText("[Notes](/school/notes/a.md#L4-L8)", {
      cwd: "/school",
      threadRef,
    });
    expect(chip(screen.container).getAttribute("href")).toBe("/school/notes/a.md#L4-L8");
    await userEvent.hover(chip(screen.container));
    await expect.element(page.getByText("/school/notes/a.md#L4-L8")).toBeVisible();
  });
});

describe("ChatMarkdown skill chips", () => {
  it("shows the skill's details and opens its instructions", async () => {
    setup();
    const threadRef = {
      environmentId: EnvironmentId.make("workspace"),
      threadId: ThreadId.make("thread"),
    };
    await using screen = await renderText("Run $review now", {
      threadRef,
      skills: [
        {
          name: "review",
          displayName: "Review",
          description: "Reviews the current branch.",
          path: "/skills/review/SKILL.md",
          enabled: true,
        },
      ],
    });
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});

    await userEvent.click(screen.getByRole("button", { name: "Skill Review. Show details" }));
    await expect.element(page.getByText("Reviews the current branch.")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "View instructions" }));

    expect(openFile).toHaveBeenCalledExactlyOnceWith(threadRef, "/skills/review/SKILL.md");
  });

  it("names a mentioned model as its provider does, without a thread", async () => {
    setup();
    await using screen = await renderText("Ask (model:codex/gpt-6.1), not model:openai/gpt-4o.", {
      environmentId: EnvironmentId.make("models"),
    });

    await expect
      .element(screen.getByRole("button", { name: "Model GPT-6.1. Show details" }))
      .toBeVisible();
    expect(buttonsLabelled(screen.container, "Model gpt-4o. Show details")).toEqual([]);
    expect(screen.container.textContent).toBe("Ask (GPT-6.1), not model:openai/gpt-4o.");
  });
});

it("labels a details toggle with its own summary", async () => {
  setup();
  await using screen = await renderText(
    "<details><summary>Custom Title</summary>\n\nHidden body\n\n</details>",
  );
  await userEvent.click(screen.getByRole("button", { name: "Custom Title" }));
  await expect.element(screen.getByText("Hidden body")).toBeVisible();
  expect(
    screen.container.querySelector("[data-markdown-details-content]")?.textContent?.trim(),
  ).toBe("Hidden body");
});

it("renders a read-only excerpt with nothing focusable or clickable", async () => {
  setup();
  settingsOverrides.mathRenderingEnabled = true;
  const text = [
    "Ask (model:codex/gpt-6.1) about $x^2$ in `/tmp/project/src/App.tsx`.",
    "",
    "- [ ] Review the change",
    "- [x] Ship it",
    "",
    '::artifact-template{skill_name="artifact-template-hello-world" skill_directory="/skills/artifact-template-hello-world" display_name="Hello World" artifact_kind="document"}',
  ].join("\n");
  await using screen = await renderText(text, {
    environmentId: EnvironmentId.make("models"),
    readOnlyExcerpt: true,
    onUseArtifactTemplate: () => {},
  });
  await expect.element(screen.getByText("Hello World", { exact: true })).toBeVisible();
  expect(screen.container.querySelector("[data-markdown-math]")).not.toBeNull();
  expect(
    screen.container.querySelector("button,a[href],input,[tabindex]")?.outerHTML,
  ).toBeUndefined();
  expect(screen.container.textContent).toContain("Ask (model:codex/gpt-6.1) about");
  expect(screen.container.textContent).toContain("/tmp/project/src/App.tsx");
});

describe("ChatMarkdown headings", () => {
  it("keeps insight streaming, reference links, and heading anchors in one message", async () => {
    setup();
    const rule = "─".repeat(20);
    const text = `## Setup\n\nBefore [source][src].\n\n★ Insight ${rule}\nA **streaming** note.`;
    const message = (text: string, isStreaming: boolean) => (
      <ChatMarkdown
        cwd={undefined}
        text={text}
        renderInsights
        lineBreaks
        isStreaming={isStreaming}
      />
    );
    await using screen = await render(message(text, true));
    await expect.element(screen.getByRole("note")).toHaveTextContent("Insight A streaming note.");
    await screen.rerender(
      message(
        `${text}\n${rule}\n\n## Setup\n\nAfter [source][src].\n\n[src]:\n  https://example.com`,
        false,
      ),
    );
    await expect.element(screen.getByRole("note")).toHaveTextContent("Insight A streaming note.");
    expect([...screen.container.querySelectorAll("h2")].map((heading) => heading.id)).toEqual([
      "user-content-setup",
      "user-content-setup-1",
    ]);
    expect(
      [...screen.container.querySelectorAll("a")].filter(
        (link) => link.href === "https://example.com/",
      ),
    ).toHaveLength(2);
    await expect.element(screen.getByRole("note")).not.toHaveTextContent("After");
  });

  it("never gives two headings the same id, even when a suffix matches another heading", async () => {
    setup();
    await using screen = await renderText(
      '## Setup\n\n## Setup\n\n## Setup-1\n\n<h2 id="install-1">Pinned</h2>\n\n## Install\n\n## Install',
      { parseRawHtml: true },
    );
    const { container } = screen;
    expect([...container.querySelectorAll("h2")].map((heading) => heading.id)).toEqual([
      "user-content-setup",
      "user-content-setup-1",
      "user-content-setup-1-1",
      "user-content-install-1",
      "user-content-install",
      "user-content-install-2",
    ]);
  });
});

describe("ChatMarkdown inline code selection", () => {
  it("selects only a word on double-click in inline and fenced code", async () => {
    setup();
    await using screen = await renderText(
      "Run `migration-gate --dry-run` first.\n\n```txt\nfenced-block word\n```",
    );
    await userEvent.dblClick(screen.getByText("migration-gate --dry-run"), {
      position: { x: 12, y: 8 },
    });
    expect(window.getSelection()?.toString()).toBe("migration");

    window.getSelection()?.removeAllRanges();
    const fenced = screen.container.querySelector("pre code")!;
    await userEvent.dblClick(fenced, { position: { x: 4, y: 4 } });
    expect(window.getSelection()?.toString()).toBe("fenced");
  });

  it("selects the whole line on triple-click beside a favicon link or a file chip", async () => {
    setup();
    await using screen = await renderText(
      "Before [docs](https://example.com/docs) after words\n\nBefore [App.tsx](/tmp/project/src/App.tsx) after words",
    );
    const tripleClickWord = async (paragraph: HTMLElement, word: string) => {
      const text = [...paragraph.childNodes].find((node) => node.textContent?.includes(word))!;
      const range = document.createRange();
      range.setStart(text, text.textContent!.indexOf(word));
      range.setEnd(text, text.textContent!.indexOf(word) + word.length);
      const wordBox = range.getBoundingClientRect();
      const paragraphBox = paragraph.getBoundingClientRect();
      window.getSelection()?.removeAllRanges();
      await userEvent.tripleClick(paragraph, {
        position: {
          x: wordBox.left - paragraphBox.left + wordBox.width / 2,
          y: wordBox.top - paragraphBox.top + wordBox.height / 2,
        },
      });
      return window.getSelection()?.toString().trim();
    };

    const paragraphs = screen.container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    const selections = [];
    const lines = [];
    for (const paragraph of paragraphs) {
      lines.push(paragraph.textContent?.trim(), paragraph.textContent?.trim());
      selections.push(
        await tripleClickWord(paragraph, "Before"),
        await tripleClickWord(paragraph, "after"),
      );
    }
    expect(selections).toEqual(lines);
  });
});

it("uses the tile's color scheme for every Markdown callout heading", async () => {
  setup();
  const text = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"]
    .map((kind) => `> [!${kind}]\n> Sample text.`)
    .join("\n\n");
  const workspace = (dark: boolean) => (
    <div className={dark ? "dark" : undefined} style={{ colorScheme: dark ? "dark" : "light" }}>
      <section style={{ colorScheme: "light" }} aria-label="Light tile">
        <ChatMarkdown cwd="/tmp/project" text={text} />
      </section>
      <section style={{ colorScheme: "dark" }} aria-label="Dark tile">
        <ChatMarkdown cwd="/tmp/project" text={text} />
      </section>
    </div>
  );
  await using screen = await render(workspace(false));
  const headingColors = (tile: string) =>
    Array.from(
      screen
        .getByRole("region", { name: tile })
        .element()
        .querySelectorAll("[data-markdown-alert-label]"),
      (heading) => getComputedStyle(heading).color,
    );
  const light = headingColors("Light tile");
  const dark = headingColors("Dark tile");
  expect(light).toHaveLength(5);
  expect(dark).toHaveLength(5);
  await screen.rerender(workspace(true));
  expect(headingColors("Light tile")).toEqual(light);
  expect(headingColors("Dark tile")).toEqual(dark);
  expect(dark.filter((color, i) => color !== light[i])).toHaveLength(5);
});

describe("ChatMarkdown copy", () => {
  it("copies a fully selected callout as alert Markdown and a partial one as text", async () => {
    setup();
    await using screen = await renderText("> [!WARNING]\n> Back up first.");
    const [label, body] = screen.container.querySelectorAll('[role="note"] > p');
    const select = (startNode: Node, endNode: Node, endOffset: number) => {
      const range = document.createRange();
      range.setStart(startNode, 0);
      range.setEnd(endNode, endOffset);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return chatMarkdownClipboardPayload(selection)?.text;
    };
    const labelText = label!.lastChild!;
    const bodyText = body!.firstChild!;

    expect(select(labelText, bodyText, bodyText.textContent!.length)).toBe(
      "> [!WARNING]\n> Back up first.",
    );
    expect(select(labelText, bodyText, "Back up".length)).toBe("Warning\n\nBack up");
  });

  it("copies part of inline code without prose escapes", async () => {
    setup();
    await using screen = await renderText("Read `items[0]*_x` and a*b*c.");
    const code = screen.container.querySelector("p code")!.firstChild!;
    const range = document.createRange();
    range.setStart(code, 0);
    range.setEnd(code, "items[0]*_".length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("items[0]*_");
  });

  it.each([
    {
      source: "10. First\n11. Second\n12. Third\n\nAfter.",
      from: "Second",
      text: "11. Second\n12. Third\n\nAfter.",
    },
    {
      source: "1. A\n2. B\n7. C\n8. D\n\nAfter.",
      from: "D",
      userMessage: true,
      text: "8. D\n\nAfter.",
    },
    {
      source: "1. Outer\n2. Next\n   1. Inner\n   2. Deeper\n\nAfter.",
      from: "Deeper",
      text: "2. 2. Deeper\n\nAfter.",
    },
  ])(
    "keeps the shown numbers when a copy starts at $from and ends past the list",
    async ({ source, from, userMessage, text }) => {
      setup();
      await using screen = await renderText(
        source,
        userMessage ? { extraRemarkPlugins: SOURCE_NUMBER_PLUGINS } : {},
      );
      const start = [...screen.container.querySelectorAll("li")]
        .flatMap((item) => [...item.childNodes])
        .find((node) => node.nodeType === Node.TEXT_NODE && node.textContent === from)!;
      const after = [...screen.container.querySelectorAll("p")].at(-1)!.firstChild!;
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEnd(after, after.textContent!.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const payload = chatMarkdownClipboardPayload(selection);
      expect(payload?.text).toBe(text);
      // Rich paste numbers its list from the same start.
      expect(
        new DOMParser()
          .parseFromString(payload!.html, "text/html")
          .querySelector("li")
          ?.closest("ol")?.start,
      ).toBe(Number(text.split(".")[0]));
    },
  );
});

describe("ChatMarkdown file chip tooltips", () => {
  it("wraps a long path so its file name stays inside the tooltip", async () => {
    setup();
    const path =
      "/tmp/project/packages/client-runtime/src/state/generated/environment-connection-handshake-retry-policy-fixtures.ts";
    await using screen = await renderText(`See [the fixtures](${path}).`);

    await userEvent.hover(screen.container.querySelector(".chat-markdown-file-link")!);
    const tooltip = page.getByText(path);
    await expect.element(tooltip).toBeVisible();

    const popup = tooltip.element().closest("[data-side]")!;
    const pathEnd = document.createRange();
    pathEnd.selectNodeContents(tooltip.element());
    expect(pathEnd.getBoundingClientRect().right).toBeLessThanOrEqual(
      popup.getBoundingClientRect().right,
    );
  });
});

describe("ChatMarkdown editor deep links", () => {
  const hrefs = (container: HTMLElement) =>
    [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));

  it("keeps local editor file links", async () => {
    setup();
    await using screen = await renderText(
      "[file.md line 3](cursor://file/Users/me/repo/file.md:3) and [same](vscode://file/Users/me/repo/file.md:3:7)",
    );
    expect(hrefs(screen.container)).toEqual([
      "cursor://file/Users/me/repo/file.md:3",
      "vscode://file/Users/me/repo/file.md:3:7",
    ]);
  });

  it("still drops other editor links and unknown schemes", async () => {
    setup();
    await using screen = await renderText(
      "[prompt](cursor://anysphere.cursor-deeplink/prompt?text=hi) [user](cursor://me@file/Users/me/file.md) [unknown](foo://file/Users/me/file.md)",
    );
    expect(screen.container.innerHTML).not.toContain("://");
    expect(hrefs(screen.container).filter(Boolean)).toEqual([]);
  });
});

describe("ChatMarkdown Windows file links", () => {
  const environmentId = EnvironmentId.make("env-windows");
  const renderWindows = (text: string, parseRawHtml: boolean) =>
    renderText(text, {
      cwd: "C:/Users/shawn/project",
      environmentId,
      lineBreaks: !parseRawHtml,
      parseRawHtml,
    });
  const fileHrefs = (container: HTMLElement) =>
    [...container.querySelectorAll(".chat-markdown-file-link")].map((chip) =>
      chip.getAttribute("href"),
    );

  it("still rejects unsafe schemes", async () => {
    setup();
    for (const parseRawHtml of [true, false]) {
      await using screen = await renderWindows(
        "[unsafe](javascript:alert(1)) and [unknown](d:alert(1))",
        parseRawHtml,
      );
      const { container } = screen;
      expect(container.innerHTML).not.toContain("javascript:");
      expect(container.innerHTML).not.toContain("d:alert");
      expect(fileHrefs(container)).toEqual([]);
    }
  });
});

describe("ChatMarkdown host media", () => {
  it("explains a host video the connection cannot read instead of offering a retry", async () => {
    setup();
    await using screen = await renderText("![Demo](/tmp/demo.mp4)", {
      threadRef: {
        environmentId: EnvironmentId.make(deniedEnvironmentId),
        threadId: ThreadId.make("thread"),
      },
    });
    await vi.waitFor(() =>
      expect(screen.container.textContent).toContain(MISSING_FILE_ACCESS_MESSAGE),
    );
    expect(screen.container.textContent).not.toContain("Retry video");
  });
});

describe("ChatMarkdown flagged passages", () => {
  // Anchors a quote in the message's Markdown, as a flag saves it.
  const sourceAnchor = (markdown: string, quote: string) => {
    const start = markdown.indexOf(quote);
    const end = start + quote.length;
    return {
      text: quote,
      start,
      end,
      prefix: markdown.slice(Math.max(0, start - 32), start),
      suffix: markdown.slice(end, end + 32),
    };
  };
  const shown = (range: Range | null) => range?.toString().replace(/\s+/g, " ").trim() ?? null;

  it.each([
    {
      name: "blockquote",
      markdown: "Send this:\n\n> Hi Dana, v2.3 is live.\n> Thanks for waiting.\n\nDone.",
      quote: "> Hi Dana, v2.3 is live.\n> Thanks for waiting.",
      rendered: "Hi Dana, v2.3 is live. Thanks for waiting.",
    },
    {
      name: "message with an emoji",
      markdown: "Status 🚀: **v2.3** is live.",
      quote: "**v2.3**",
      rendered: "v2.3",
    },
    {
      name: "emphasis",
      markdown: "Release notes: **v2.3** is live, and *soon* more.",
      quote: "**v2.3** is live, and *soon*",
      rendered: "v2.3 is live, and soon",
    },
    {
      name: "link",
      markdown: "Read the [changelog](https://example.com/changes) before you ship.",
      quote: "[changelog](https://example.com/changes) before",
      rendered: "changelog before",
    },
    {
      name: "inline code",
      markdown: "Turn on `csvExport` for the beta group.",
      quote: "`csvExport` for the beta",
      rendered: "csvExport for the beta",
    },
    {
      name: "list",
      markdown: "Steps:\n\n- Build signed\n- Ship to staging\n- Announce\n",
      quote: "- Build signed\n- Ship to staging",
      rendered: "Build signed Ship to staging",
    },
  ])("finds a Markdown quote in a $name as rendered", async ({ markdown, quote, rendered }) => {
    setup();
    await using screen = await renderText(markdown);
    await expect.element(screen.getByText(/./).first()).toBeVisible();
    const anchor = sourceAnchor(markdown, quote);
    const selector = markdownQuoteSelector(markdown, anchor);
    expect(shown(resolveAssistantCitationRange(screen.container, selector!))).toBe(rendered);
  });

  it.each(["", "[react 1:ack]\n\n"])("keeps repeated text anchored after %s", async (header) => {
    setup();
    const markdown = "**Ship it** today.\n\nShip it later.";
    await using screen = await renderText(markdown);
    await expect.element(screen.getByText("today.", { exact: false })).toBeVisible();
    const source = header + markdown;
    const selector = markdownQuoteSelector(source, sourceAnchor(source, "**Ship it**"));
    expect(selector?.prefix).toBe("");
    const range = resolveAssistantCitationRange(screen.container, selector!);
    expect(shown(range)).toBe("Ship it");
    expect(range?.startContainer.parentElement?.tagName).toBe("STRONG");
  });

  it("reads nothing from Markdown that no longer has the quote at its offsets", () => {
    const markdown = "Release notes: **v2.3** is live.";
    const anchor = sourceAnchor(markdown, "**v2.3**");
    expect(markdownQuoteSelector(`Update. ${markdown}`, anchor)).toBeNull();
  });
});
