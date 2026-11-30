export function machineWarningLabel(
  warnings: ReadonlyArray<{ readonly reasons: readonly string[] }>,
) {
  const counts = new Map<string, number>();
  for (const { reasons } of warnings) {
    for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }

  return [...counts]
    .map(([reason, count]) => {
      if (count === 1) return reason;
      const shortReason = reason === "Low disk space" ? "Low disk" : reason;
      return `${shortReason} on ${count} machines`;
    })
    .join(", ");
}
