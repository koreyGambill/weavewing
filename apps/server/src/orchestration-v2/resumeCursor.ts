/**
 * Whether a client may continue from the sequence it holds. The thread list, an open thread and the
 * arcs and goals all ask here, so that a better check reaches each of them.
 *
 * It does not notice a database restored from a backup that has already passed the client's sequence.
 */
export const isCursorKnown = (afterSequence: number, latestSequence: number) =>
  afterSequence <= latestSequence;

/** Whether nothing between the client's sequence and the latest one is missing from the log. */
export const isGapComplete = (
  afterSequence: number,
  latestSequence: number,
  retainedEvents: number,
) => retainedEvents === latestSequence - afterSequence;
