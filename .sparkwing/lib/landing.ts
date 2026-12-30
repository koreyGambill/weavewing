import { ConcurrencyGroup, type Job } from "@sparkwing/sdk";

// `land-check` in .xwing-env.yaml runs landings in a Sparkwing home of their own. The usual home grants
// nothing while other work fills the computer, not even the least a job can ask for. A home that holds
// no job starts the first one whatever else runs, and the usual home sees a landing's CPU as outside
// load, so its own work waits for it.
const LANDING = new ConcurrencyGroup("weavewing-landing", { capacity: 1, scope: "box" });

/** The least Sparkwing can charge a job; the landing's small jobs before it ask for as much. */
export const LANDING_CORES = 0.25;

/** Lets one landing at a time run its checks. */
export function asLanding<T>(job: Job<T>): Job<T> {
  return job.concurrency(LANDING);
}

/**
 * Test files a landing runs at once. Landings passed with four up to a load of 30 on 16 cores. Beyond
 * twice the cores nothing is known, and browser tests give up after 15 s, so it takes two.
 */
export function landingWorkers(load: number, cores: number): string {
  return load >= cores * 2 ? "2" : "4";
}
