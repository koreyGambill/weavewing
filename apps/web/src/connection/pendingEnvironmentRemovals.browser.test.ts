import { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";

import {
  makePendingEnvironmentRemovals,
  PENDING_REMOVALS_STORAGE_KEY,
} from "./pendingEnvironmentRemovals";

const run = Effect.runPromise;

it("keeps an unfinished removal for the next window, and reads damaged notes as none", async () => {
  const [office, home] = [EnvironmentId.make("office"), EnvironmentId.make("home")];
  const notes = makePendingEnvironmentRemovals();
  await run(notes.add(office));
  await run(notes.add(home));
  await run(notes.add(office));
  const afterRestart = makePendingEnvironmentRemovals();
  await run(afterRestart.markDelisted(home));
  expect(await run(notes.list)).toEqual([
    { environmentId: office, delisted: false },
    { environmentId: home, delisted: true },
  ]);
  await run(afterRestart.done(office));
  expect(await run(notes.list)).toEqual([{ environmentId: home, delisted: true }]);

  localStorage.setItem(PENDING_REMOVALS_STORAGE_KEY, "{");
  expect(await run(notes.list)).toEqual([]);
});
