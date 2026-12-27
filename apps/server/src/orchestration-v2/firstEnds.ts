const REMEMBERED_ENDS = 1_000;

/**
 * Tells an ended run or subagent's end from its later saves: noting a helper's report, for
 * example, saves it again. One that resumed ends anew. After a server restart, or many other
 * ends, a later save counts as an end once more.
 */
export function makeFirstEnds() {
  const ended = new Set<string>();
  return (id: string, hasEnded: boolean): boolean => {
    if (!hasEnded) {
      ended.delete(id);
      return false;
    }
    if (ended.has(id)) return false;
    ended.add(id);
    const [oldest] = ended;
    if (ended.size > REMEMBERED_ENDS && oldest !== undefined) ended.delete(oldest);
    return true;
  };
}
