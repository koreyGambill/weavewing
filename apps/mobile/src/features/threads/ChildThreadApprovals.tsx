import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@weave/contracts";
import type { ChildThreadApproval } from "@weave/client-runtime/state/thread-requests";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { ScrollView, View } from "react-native";
import Animated, { useAnimatedStyle, type DerivedValue } from "react-native-reanimated";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { PendingApprovalCard } from "./PendingApprovalCard";

function ChildApproval({ entry }: { entry: ChildThreadApproval }) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  return (
    <View className="mx-3.5 my-2 gap-2">
      <PendingApprovalCard
        canOperateThread={canRespond}
        approval={entry.approval}
        status={entry.status}
        source={entry.title}
        respondingApprovalId={responding ? entry.approval.requestId : null}
        onRespond={async (requestId, decision, feedback, repeat) => {
          if (!canRespond || responding) return;
          setResponding(true);
          const result = await respond({
            environmentId: entry.thread.environmentId,
            input: {
              threadId: entry.thread.threadId,
              requestId,
              decision,
              ...(feedback === undefined ? {} : { feedback }),
              ...(repeat ? { repeat } : {}),
            },
          });
          setResponding(false);
          return result;
        }}
      />
    </View>
  );
}

export function ChildThreadApprovals({
  threadRef,
  maxHeight,
}: {
  threadRef: ScopedThreadRef | null;
  maxHeight: DerivedValue<number>;
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: Math.min(320, maxHeight.value / 2) }));
  if (approvals.length === 0) return null;
  return (
    <Animated.View style={heightStyle} className="overflow-hidden">
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        {approvals.map((entry) => (
          <ChildApproval
            key={JSON.stringify([
              entry.thread.environmentId,
              entry.thread.threadId,
              entry.approval.requestId,
            ])}
            entry={entry}
          />
        ))}
      </ScrollView>
    </Animated.View>
  );
}
