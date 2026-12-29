import { EnvironmentId, RunId, ThreadId } from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { setThreadFindQuery, openThreadFind } from "./threadFindStore";
import { useThreadFind } from "./useThreadFind";

const server = vi.hoisted(() => ({
  answer: (_input: { start?: { entryId: string } }): unknown => null,
  pending: true,
}));
vi.mock("~/state/orchestration", () => ({
  orchestrationEnvironment: { threadFindProgressive: (target: unknown) => target },
}));
vi.mock("~/state/entities", () => ({ useThreadProjection: () => null }));
vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (target: { input: { start?: { entryId: string } } } | null) => ({
    data: target && server.answer(target.input),
    error: null,
    isPending: server.pending,
    refresh: () => {},
  }),
}));

const THREAD = {
  environmentId: EnvironmentId.make("environment-local"),
  threadId: ThreadId.make("thread-find-number"),
};
const runId = RunId.make("run-1");
const at = (entryId: string, startIndex: number) => ({ entryId, runId, startIndex, count: 1 });

function Find() {
  const { barProps } = useThreadFind({ thread: THREAD, enabled: true, progressive: true });
  return (
    <button type="button" onClick={barProps.onNext}>
      {`${barProps.activeIndex + 1}/${barProps.matchCount}`}
    </button>
  );
}

it("numbers a stepped-to message anew when the finished count has no room for it", async () => {
  const messages = {
    complete: false,
    searchingWork: true,
    snapshotSequence: 1,
    totalMatches: 2,
    activeIndex: 0,
    match: { entryId: "first", runId, occurrence: 0 },
    navigation: [at("first", 0), at("second", 1)],
  };
  const all = { snapshotSequence: 1, totalMatches: 90, activeIndex: 3 };
  const finished = { ...all, match: messages.match, navigation: [at("first", 3), at("step", 4)] };
  const fromSecond = {
    ...all,
    activeIndex: 60,
    match: { entryId: "second", runId, occurrence: 0 },
    navigation: [at("second", 60)],
  };
  server.answer = () => messages;
  const threadKey = scopedThreadKey(THREAD);
  openThreadFind(threadKey);
  setThreadFindQuery(threadKey, "needle");
  await using screen = await render(<Find />);
  await screen.getByText("1/2").click();
  await expect.element(screen.getByText("2/2")).toBeVisible();

  server.pending = false;
  server.answer = ({ start }) => (start?.entryId === "second" ? fromSecond : finished);
  await screen.rerender(<Find />);
  await expect.element(screen.getByText("61/90")).toBeVisible();
});
