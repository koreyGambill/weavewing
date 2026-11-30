import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, HostPressureLevel } from "@t3tools/contracts";

import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { formatBytes } from "../../lib/formatBytes";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQueryRefresh } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { UsageRow } from "./ThreadDetailsUsage";

const tone = (level: HostPressureLevel | undefined) =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;
const percent = (fraction: number) => Math.round(fraction * 100);

export function ThreadDetailsMachineLoad({ environmentId }: { environmentId: EnvironmentId }) {
  const connected = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => presentation?.connection.phase === "connected",
  );
  return connected ? <MachineLoad key={environmentId} environmentId={environmentId} /> : null;
}

function MachineLoad({ environmentId }: { environmentId: EnvironmentId }) {
  const resources = serverEnvironment.hostResources({ environmentId, input: {} });
  const query = useEnvironmentQueryRefresh(resources);
  useLiveRefresh(
    () => {
      if (!query.isPending()) query.refresh();
    },
    { key: `host-resources:${environmentId}`, intervalMs: 10_000 },
  );
  const result = useAtomValue(resources);
  if (result._tag !== "Success") return null;

  const sample = result.value;
  const cpu = sample.cpuUtilization === null ? null : percent(sample.cpuUtilization);
  const used = sample.totalMemoryBytes - sample.availableMemoryBytes;
  const { diskFreeBytes, diskTotalBytes } = sample;
  return (
    <ThreadDetailsSection
      headingId="thread-details-machine-load-heading"
      title="Machine load"
      showHeading={false}
    >
      <div className="grid grid-cols-[auto_minmax(2rem,1fr)_auto] gap-x-2 text-xs">
        <UsageRow
          label="CPU"
          fill={cpu}
          tone={tone(sample.pressure?.cpu)}
          value={cpu === null ? "Unavailable" : `${cpu}%`}
          tooltip={`${sample.cpuCount} logical CPUs`}
          muted
        />
        <UsageRow
          label="Memory"
          fill={sample.totalMemoryBytes > 0 ? percent(used / sample.totalMemoryBytes) : null}
          tone={tone(sample.pressure?.memory)}
          value={`${formatBytes(used)} / ${formatBytes(sample.totalMemoryBytes)}`}
          tooltip={`${formatBytes(sample.availableMemoryBytes)} available`}
          muted
        />
        {diskFreeBytes != null && diskTotalBytes != null && diskTotalBytes > 0 ? (
          <UsageRow
            label="Disk"
            fill={percent(1 - diskFreeBytes / diskTotalBytes)}
            tone={tone(sample.pressure?.disk)}
            value={`${formatBytes(diskFreeBytes)} free`}
            tooltip="Volume with the least room for Weavewing data or worktrees"
            muted
          />
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
