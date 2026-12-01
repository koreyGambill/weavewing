import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId } from "./baseSchemas.ts";

const EpochMillis = NonNegativeInt;
const Cores = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));
const Share = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

/**
 * A section whose source could not be read. `reason` is an open code rather than a literal union
 * so a reason added later never fails an older client's decode; `detail` is one sentence to show,
 * never a path or host name.
 */
const ThroughputNotMeasured = Schema.Struct({
  status: Schema.Literal("not-measured"),
  measuredAt: EpochMillis,
  source: Schema.String,
  reason: Schema.String,
  detail: Schema.String,
});
export type ThroughputNotMeasured = typeof ThroughputNotMeasured.Type;

/** Each section is measured or says why not, and always names its source and when it was read. */
const throughputSection = <S extends Schema.Top>(data: S) =>
  Schema.Union([
    Schema.Struct({
      status: Schema.Literal("measured"),
      measuredAt: EpochMillis,
      source: Schema.String,
      data,
    }),
    ThroughputNotMeasured,
  ]);

const ThroughputMachine = Schema.Struct({
  cores: NonNegativeInt,
  load1: Cores,
  load5: Cores,
  load15: Cores,
  /** Cores busy over a short sample; null when the sample failed. */
  busyCores: Schema.NullOr(Cores),
});
export type ThroughputMachine = typeof ThroughputMachine.Type;

const ThroughputScheduler = Schema.Struct({
  capacityCores: Cores,
  /** Cores reserved by the leases of admitted jobs. */
  heldCores: Cores,
  /** CPU admitted jobs used when Sparkwing last sampled them. */
  admittedCores: Cores,
  /** False when some admitted job has no CPU sample yet. */
  admittedMeasured: Schema.Boolean,
  /** CPU used outside admitted jobs, Sparkwing's smoothed estimate; null when it reports none. */
  externalCores: Schema.NullOr(Cores),
  /** Jobs that asked the machine's admission for cores and are still waiting. */
  waiting: NonNegativeInt,
});
export type ThroughputScheduler = typeof ThroughputScheduler.Type;

/**
 * Sparkwing's own estimate of the CPU outside admitted jobs, `external / (admitted + external)`,
 * from one queue snapshot; `measuredAt` is when Sparkwing measured it.
 */
const ThroughputCpuShare = Schema.Struct({
  share: Share,
  admittedCores: Cores,
  externalCores: Cores,
});
export type ThroughputCpuShare = typeof ThroughputCpuShare.Type;

const ThroughputGates = Schema.Struct({
  /** The span the records cover: 24 hours, or less when the read stopped at its cap. */
  windowMs: NonNegativeInt,
  /** Jobs the scheduler admitted in the window. */
  admitted: NonNegativeInt,
  /** Admitted jobs whose grant reported a wait; the wait statistics cover only these. */
  waitSamples: NonNegativeInt,
  waitP50Ms: Schema.NullOr(NonNegativeInt),
  waitP90Ms: Schema.NullOr(NonNegativeInt),
  waitedOver5Min: NonNegativeInt,
  /** Admitted jobs that released their lease in the window, which the run times cover. */
  finished: NonNegativeInt,
  runP50Ms: Schema.NullOr(NonNegativeInt),
  runP90Ms: Schema.NullOr(NonNegativeInt),
  /** The read stopped at its record cap, so the oldest part of the window is missing. */
  truncated: Schema.Boolean,
});
export type ThroughputGates = typeof ThroughputGates.Type;

const ThroughputDispatch = Schema.Struct({
  windowMs: NonNegativeInt,
  /** Jobs the scheduler admitted in the window. */
  grants: NonNegativeInt,
  perMinute: Cores,
});
export type ThroughputDispatch = typeof ThroughputDispatch.Type;

/** A count for one period; null when the source does not reach back to it. */
const ThroughputBucket = Schema.Struct({
  startAt: EpochMillis,
  count: Schema.NullOr(NonNegativeInt),
});
export type ThroughputBucket = typeof ThroughputBucket.Type;

const ThroughputLandings = Schema.Struct({
  projectTitle: Schema.String,
  branch: Schema.String,
  /** The last 24 hours, oldest first, one bucket per hour. */
  perHour: Schema.Array(ThroughputBucket),
  /** The last 14 days, oldest first, one bucket per server-local day. */
  perDay: Schema.Array(ThroughputBucket),
  /** Updates recorded when this checkout pushed, at push time. */
  byPush: NonNegativeInt,
  /** Updates recorded when this checkout fetched, which fold several landings into one. */
  byFetch: NonNegativeInt,
  /** Updates whose reflog message is neither a push nor a fetch, such as a manual update. */
  byOther: NonNegativeInt,
  lastUpdateAt: Schema.NullOr(EpochMillis),
  /** The checkout's history of the branch starts here; earlier buckets are null. */
  measuredSince: EpochMillis,
});
export type ThroughputLandings = typeof ThroughputLandings.Type;

const ThroughputControllerCpu = Schema.Struct({
  cores: Cores,
  /** Cores as a share of the machine's cores. */
  share: Share,
  sampleMs: NonNegativeInt,
});
export type ThroughputControllerCpu = typeof ThroughputControllerCpu.Type;

const ThroughputLatency = Schema.Struct({
  /** The span the requests actually cover, which can be shorter than asked for. */
  windowMs: NonNegativeInt,
  requests: NonNegativeInt,
  meanMs: Cores,
  p90Ms: Cores,
});
export type ThroughputLatency = typeof ThroughputLatency.Type;

export const ThroughputSummaryInput = Schema.Struct({
  /** The project whose default branch counts landings. */
  projectId: Schema.optionalKey(ProjectId),
});
export type ThroughputSummaryInput = typeof ThroughputSummaryInput.Type;

const ThroughputMachineSection = throughputSection(ThroughputMachine);
const ThroughputSchedulerSection = throughputSection(ThroughputScheduler);
const ThroughputCpuShareSection = throughputSection(ThroughputCpuShare);
const ThroughputGatesSection = throughputSection(ThroughputGates);
const ThroughputLandingsSection = throughputSection(ThroughputLandings);
const ThroughputControllerCpuSection = throughputSection(ThroughputControllerCpu);
const ThroughputLatencySection = throughputSection(ThroughputLatency);
const ThroughputDispatchSection = throughputSection(ThroughputDispatch);

/** How busy this environment's machine is and how its work flows, for one request. */
export const ThroughputSummary = Schema.Struct({
  generatedAt: EpochMillis,
  machine: ThroughputMachineSection,
  scheduler: ThroughputSchedulerSection,
  cpuShare: ThroughputCpuShareSection,
  gates: ThroughputGatesSection,
  landings: ThroughputLandingsSection,
  controllerCpu: ThroughputControllerCpuSection,
  /** How fast the scheduler admits jobs over the last 15 minutes, from the admission journal. */
  dispatch: ThroughputDispatchSection,
  controllerLatency15m: ThroughputLatencySection,
  controllerLatency24h: ThroughputLatencySection,
});
export type ThroughputSummary = typeof ThroughputSummary.Type;
