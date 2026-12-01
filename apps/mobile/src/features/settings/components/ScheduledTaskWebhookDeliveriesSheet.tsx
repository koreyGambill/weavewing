import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScheduledTask,
  type ScheduledTaskWebhookDelivery,
  type ScheduledTaskWebhookDeliveryId,
  type ScheduledTaskWebhookDeliverySummary,
} from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { FitSheet } from "../../../components/ui/FitSheet";
import { Sheet } from "../../../components/ui/Sheet";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { webhookDeliveryLabel, webhookDeliveryLabelClassName } from "../scheduledTaskPresentation";

const deliveryTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

function formatDeliveryTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : deliveryTime.format(date);
}

/**
 * Recent requests to a webhook task, with an in-place detail view. Both reads need operate
 * access on the task's environment, so the sheet mounts them only while that scope is live.
 */
export function ScheduledTaskWebhookDeliveriesSheet({
  environmentId,
  task,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: Pick<ScheduledTask, "id" | "title">;
  readonly onClose: () => void;
}) {
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [selectedId, setSelectedId] = useState<ScheduledTaskWebhookDeliveryId | null>(null);

  return (
    <Sheet
      title="Webhook deliveries"
      onClose={onClose}
      {...(canOperate && selectedId !== null ? { onBack: () => setSelectedId(null) } : {})}
    >
      <FitSheet
        key={canOperate ? (selectedId ?? "deliveries") : "unavailable"}
        header={null}
        contentContainerClassName="gap-3 px-5 pt-4"
      >
        <Text className="font-t3-medium text-base">{task.title}</Text>
        {!canOperate ? (
          <Text className="text-sm text-foreground-muted">
            Viewing deliveries needs permission to operate this environment.
          </Text>
        ) : selectedId === null ? (
          <DeliveryList environmentId={environmentId} task={task} onSelect={setSelectedId} />
        ) : (
          <DeliveryDetail
            environmentId={environmentId}
            task={task}
            deliveryId={selectedId}
            onBack={() => setSelectedId(null)}
          />
        )}
      </FitSheet>
    </Sheet>
  );
}

function DeliveryList({
  environmentId,
  task,
  onSelect,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: Pick<ScheduledTask, "id">;
  readonly onSelect: (id: ScheduledTaskWebhookDeliveryId) => void;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTaskWebhookDeliveries({
      environmentId,
      input: { id: task.id, acceptAnyOutcome: true },
    }),
  );
  const deliveries = query.data?.deliveries.filter((delivery) => delivery.taskId === task.id);

  if (query.error) {
    return (
      <View className="items-start gap-3">
        <Text className="text-sm text-danger-foreground">
          Could not load deliveries: {query.error}
        </Text>
        <Button label="Try again" loading={query.isPending} onPress={query.refresh} />
      </View>
    );
  }
  if (deliveries === undefined) {
    return <Text className="text-sm text-foreground-muted">Loading deliveries…</Text>;
  }
  return (
    <>
      {deliveries.length === 0 ? (
        <Text className="text-sm text-foreground-muted">No requests yet.</Text>
      ) : (
        deliveries.map((delivery) => (
          <DeliveryRow key={delivery.id} delivery={delivery} onSelect={onSelect} />
        ))
      )}
      <Button label="Refresh" size="compact" loading={query.isPending} onPress={query.refresh} />
    </>
  );
}

function DeliveryRow({
  delivery,
  onSelect,
}: {
  readonly delivery: ScheduledTaskWebhookDeliverySummary;
  readonly onSelect: (id: ScheduledTaskWebhookDeliveryId) => void;
}) {
  const label = webhookDeliveryLabel(delivery);
  const time = formatDeliveryTime(delivery.receivedAt);
  const missing = delivery.missingFields.length;
  const notes = [
    delivery.outcome === "filtered" ? delivery.error : null,
    missing > 0 ? `${missing} empty placeholder${missing === 1 ? "" : "s"}` : null,
  ].filter((note) => note !== null && note !== "");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${delivery.method}, ${time}. Show details`}
      onPress={() => onSelect(delivery.id)}
      className="min-h-11 flex-row items-center gap-2 py-2 active:opacity-60"
    >
      <View className="min-w-0 flex-1 gap-1">
        <Text className={`font-t3-medium text-sm ${webhookDeliveryLabelClassName(delivery)}`}>
          {label}
        </Text>
        <Text className="text-sm text-foreground-secondary">
          {delivery.method} · {time}
        </Text>
        {notes.map((note) => (
          <Text key={note} className="text-sm text-foreground-muted">
            {note}
          </Text>
        ))}
      </View>
      <SymbolView
        name="chevron.right"
        size={14}
        type="monochrome"
        tintColorClassName="accent-icon-muted"
      />
    </Pressable>
  );
}

function DeliveryDetail({
  environmentId,
  task,
  deliveryId,
  onBack,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: Pick<ScheduledTask, "id">;
  readonly deliveryId: ScheduledTaskWebhookDeliveryId;
  readonly onBack: () => void;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTaskWebhookDelivery({
      environmentId,
      input: { id: task.id, deliveryId, acceptAnyOutcome: true },
    }),
  );
  const loaded = query.data?.delivery;
  // Only show the response for the row that was opened, on the task this sheet belongs to.
  const delivery =
    loaded !== undefined && loaded.id === deliveryId && loaded.taskId === task.id ? loaded : null;

  return (
    <>
      <Button label="Back" icon="chevron.left" size="compact" tone="text" onPress={onBack} />
      {query.error ? (
        <View className="items-start gap-3">
          <Text className="text-sm text-danger-foreground">
            Could not load this delivery: {query.error}
          </Text>
          <Button label="Try again" loading={query.isPending} onPress={query.refresh} />
        </View>
      ) : delivery !== null ? (
        <DeliveryFields delivery={delivery} />
      ) : loaded !== undefined ? (
        <Text className="text-sm text-foreground-muted">This delivery is no longer available.</Text>
      ) : (
        <Text className="text-sm text-foreground-muted">Loading delivery…</Text>
      )}
    </>
  );
}

function DeliveryFields({ delivery }: { readonly delivery: ScheduledTaskWebhookDelivery }) {
  const headers = Object.entries(delivery.headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");
  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text className={`font-t3-medium text-base ${webhookDeliveryLabelClassName(delivery)}`}>
          {webhookDeliveryLabel(delivery)}
        </Text>
        <Text className="text-sm text-foreground-secondary">
          {delivery.method} · {formatDeliveryTime(delivery.receivedAt)}
        </Text>
        <Text className="text-sm text-foreground-secondary">
          {delivery.contentType ?? "No content type"} · {delivery.bodyBytes} bytes
        </Text>
        {delivery.signatureVerified ? (
          <Text className="text-sm text-foreground-secondary">Signature verified</Text>
        ) : null}
      </View>
      {delivery.error ? (
        <Text
          className={
            delivery.outcome === "filtered"
              ? "text-sm text-foreground-muted"
              : "text-sm text-danger-foreground"
          }
        >
          {delivery.error}
        </Text>
      ) : null}
      <DeliveryBlock title={delivery.pendingWindow ? "Scheduled run" : "Prompt sent to the agent"}>
        {delivery.renderedPrompt ??
          (delivery.pendingWindow
            ? "Run scheduled when the window closes; no run started yet."
            : "No run was started for this request.")}
      </DeliveryBlock>
      {delivery.missingFields.length > 0 ? (
        <Text className="text-sm text-foreground-muted">
          Empty placeholders: {delivery.missingFields.join(", ")}
        </Text>
      ) : null}
      <DeliveryBlock title="Headers">{headers || "(none)"}</DeliveryBlock>
      {delivery.query ? <DeliveryBlock title="Query">{delivery.query}</DeliveryBlock> : null}
      <DeliveryBlock title={delivery.bodyTruncated ? "Body (truncated)" : "Body"}>
        {delivery.body || "(empty)"}
      </DeliveryBlock>
    </View>
  );
}

function DeliveryBlock({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-1">
      <Text className="font-t3-medium text-sm text-foreground-secondary">{title}</Text>
      <View className="rounded-lg bg-subtle px-3 py-2">
        <Text className="font-mono text-xs text-foreground">{children}</Text>
      </View>
    </View>
  );
}
