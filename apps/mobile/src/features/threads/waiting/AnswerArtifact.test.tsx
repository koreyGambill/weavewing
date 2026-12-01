import { EnvironmentId, ThreadId, ThreadWorkspaceError } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

interface Read {
  readonly data: unknown;
  readonly failure: unknown;
  readonly error: string | null;
  readonly denied: boolean;
  readonly isPending: boolean;
  readonly refresh: () => void;
}

const harness = vi.hoisted(() => ({
  reads: [] as Array<{ artifactId: string; version: number | undefined }>,
  serve: (_artifactId: string, _version: number | undefined): Read => {
    throw new Error("serve not set");
  },
}));

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("../PendingUserInputCard", () => ({
  QuestionText: (props: { markdown: string }) => <p>{props.markdown}</p>,
}));
vi.mock("./ArtifactHtmlView", () => ({ ArtifactHtmlView: () => null }));
vi.mock("../../../state/tracked-answers", () => ({
  useAnswerArtifact: (_ref: unknown, artifactId: string, version: number | undefined) => {
    harness.reads.push({ artifactId, version });
    return harness.serve(artifactId, version);
  },
}));

import { AnswerArtifact } from "./AnswerArtifact";

const threadRef = {
  environmentId: EnvironmentId.make("sample-environment"),
  threadId: ThreadId.make("sample-thread"),
};

const ready = (data: unknown): Read => ({
  data,
  failure: null,
  error: null,
  denied: false,
  isPending: false,
  refresh: () => {},
});

const sampleVersion = (title: string, version: number) => ({
  title,
  version,
  format: "markdown",
  content: `${title} body, version ${version}`,
  questions: [],
});

/** Serves `latest` versions of each artifact, without the versions listed in `gone`. */
function serveVersions(latest: Record<string, number>, gone: ReadonlyArray<number> = []) {
  return (artifactId: string, version: number | undefined): Read => {
    const shown = version ?? latest[artifactId]!;
    if (gone.includes(shown)) {
      const failure = new ThreadWorkspaceError({
        code: "not_found",
        message: "Artifact version not found.",
      });
      return { ...ready(null), failure, error: failure.message };
    }
    return ready(sampleVersion(artifactId, shown));
  };
}

async function render(artifactId: string) {
  harness.reads = [];
  const container = document.createElement("div");
  const root = createRoot(container);
  const show = (id: string) =>
    act(async () =>
      root.render(<AnswerArtifact threadRef={threadRef} artifactId={id} workspaceRoot={null} />),
    );
  await show(artifactId);
  const control = (label: string) => {
    const node = container.querySelector(`[aria-label="${label}"]`);
    if (!(node instanceof HTMLButtonElement)) throw new Error(`No control labelled ${label}`);
    return node;
  };
  return {
    container,
    show,
    control,
    press: (label: string) => act(async () => control(label).click()),
    lastRead: () => harness.reads.at(-1),
    [Symbol.asyncDispose]: () => act(async () => root.unmount()),
  };
}

it("opens on the latest version and steps one version at a time", async () => {
  const latest = { plan: 3 };
  harness.serve = serveVersions(latest);
  await using view = await render("plan");
  expect(view.lastRead()).toEqual({ artifactId: "plan", version: undefined });
  expect(view.container.textContent).toContain("Version 3, the latest");
  expect(view.control("Show newer version").disabled).toBe(true);
  expect(view.control("Show latest version").disabled).toBe(true);

  await view.press("Show older version");
  await view.press("Show older version");
  expect(view.lastRead()).toEqual({ artifactId: "plan", version: 1 });
  expect(view.container.textContent).toContain("plan body, version 1");
  expect(view.container.textContent).toContain("Version 1 of 3");
  expect(view.control("Show older version").disabled).toBe(true);

  await view.press("Show newer version");
  expect(view.lastRead()).toEqual({ artifactId: "plan", version: 2 });
  latest.plan = 4;
  await view.press("Show newer version");
  expect(view.lastRead()).toEqual({ artifactId: "plan", version: undefined });
  expect(view.container.textContent).toContain("plan body, version 4");
  expect(view.container.textContent).toContain("Version 4, the latest");
});

it("recovers from a missing earlier version without leaving the artifact", async () => {
  harness.serve = serveVersions({ plan: 3 }, [2]);
  await using view = await render("plan");
  await view.press("Show older version");
  expect(view.container.textContent).toContain("Version 2 of this artifact could not be found.");
  expect(view.container.textContent).not.toContain("plan body");

  await view.press("Show older version");
  expect(view.container.textContent).toContain("plan body, version 1");

  await view.press("Show latest version");
  expect(view.lastRead()).toEqual({ artifactId: "plan", version: undefined });
  expect(view.container.textContent).toContain("plan body, version 3");
});

it("keeps one version control row mounted during recovery and loading", async () => {
  const versions = serveVersions({ plan: 3 }, [2]);
  let returning = false;
  const loading = { ...ready(null), isPending: true };
  harness.serve = (id, version) =>
    version === 1 || (version === undefined && returning) ? loading : versions(id, version);
  await using view = await render("plan");
  const older = view.control("Show older version");
  const latest = view.control("Show latest version");

  await view.press("Show older version");
  expect(view.container.textContent).toContain("could not be found");
  expect(view.control("Show older version")).toBe(older);
  await view.press("Show older version");
  expect(view.container.textContent).toContain("Loading");
  expect(view.control("Show older version")).toBe(older);

  returning = true;
  await view.press("Show latest version");
  expect(view.container.textContent).toContain("Loading");
  expect(view.container.textContent).not.toContain("Version 3, the latest");
  expect(view.control("Show latest version")).toBe(latest);
});

it("does not label another version's content as the chosen one", async () => {
  // A server that ignores the requested version answers with its latest.
  harness.serve = (artifactId) => ready(sampleVersion(artifactId, 3));
  await using view = await render("plan");
  await view.press("Show older version");
  expect(view.lastRead()).toEqual({ artifactId: "plan", version: 2 });
  expect(view.container.textContent).toContain("Version 2 of this artifact could not be found.");
  expect(view.container.textContent).not.toContain("plan body");
});

it("opens another artifact at its own latest version", async () => {
  harness.serve = serveVersions({ plan: 3, notes: 5 });
  await using view = await render("plan");
  await view.press("Show older version");
  expect(view.lastRead()).toEqual({ artifactId: "plan", version: 2 });

  await view.show("notes");
  expect(harness.reads.filter((read) => read.artifactId === "notes")).toEqual([
    { artifactId: "notes", version: undefined },
  ]);
  expect(view.container.textContent).toContain("notes body, version 5");
  expect(view.container.textContent).not.toContain("plan body");
});

it("shows only the version label for an artifact with one version", async () => {
  harness.serve = serveVersions({ plan: 1 });
  await using view = await render("plan");
  expect(view.container.textContent).toContain("Version 1");
  expect(view.container.querySelector('[aria-label="Show older version"]')).toBeNull();
});
