import { repeatableCommandIds } from "@weave/client-runtime/goals";
import {
  AuthOrchestrationOperateScope,
  brokenFinding,
  seenCheck,
  CommandId,
  GroupError,
  type EnvironmentId,
  type GoalKeepChecking,
  type Group,
  type GroupCommand,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { uuidv4 } from "../../../lib/uuid";
import { groupEnvironment } from "../../../state/groups";
import { useEnvironmentScope } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";

const isGroupError = Schema.is(GroupError);
const REASON_CHARS = 280;

/** Why a finished goal no longer holds, and what the user can do about it from a phone. */
export function MobileBrokenGoal(props: {
  readonly goal: Group;
  readonly environmentId: EnvironmentId;
}) {
  const { goal, environmentId } = props;
  const canChange = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const dispatch = useAtomCommand(groupEnvironment.dispatch, { reportFailure: false });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  /** The check as it was when the user began to call it a false alarm. */
  const [doubted, setDoubted] = useState<GoalKeepChecking | null>(null);
  const [ids] = useState(() => repeatableCommandIds(() => CommandId.make(uuidv4())));
  const watch = goal.keepChecking;
  if (watch === undefined) return null;
  const found = brokenFinding(watch);
  const finding = doubted === null ? undefined : brokenFinding(doubted)?.lookId;

  const change = async (command: GroupCommand) => {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await dispatch({
      environmentId,
      input: { commandId: ids.idFor([command]), commands: [command] },
    });
    setPending(false);
    if (result._tag === "Success") {
      ids.succeeded();
      return setReason(null);
    }
    const failure = Option.getOrNull(Cause.findErrorOption(result.cause));
    setError(isGroupError(failure) ? failure.message : "Could not save the change.");
  };

  return (
    <View className="gap-1 rounded-xl border border-danger-foreground px-3 py-2.5">
      <Text className="font-weave-medium text-sm text-danger-foreground">No longer holds</Text>
      {/* An agent wrote these, so they show as plain text. */}
      {found ? <Text className="text-sm text-foreground">{found.sentence}</Text> : null}
      {found?.evidence.map((item) => (
        <Text key={item} className="text-xs text-foreground-secondary">
          • {item}
        </Text>
      ))}
      <Text className="text-xs text-foreground-muted">
        A second agent tried to disprove it and could not.
      </Text>
      {watch.pending?.asked ? (
        <Text className="text-sm text-foreground-muted">Checking now…</Text>
      ) : null}
      {canChange && reason === null ? (
        <View className="flex-row flex-wrap gap-x-5">
          <Action
            label="Check now"
            disabled={pending || watch.pending !== undefined}
            onPress={() =>
              void change({ type: "group.check-now", groupId: goal.id, seen: seenCheck(watch) })
            }
          />
          <Action
            label="False alarm…"
            disabled={pending}
            onPress={() => {
              setDoubted(watch);
              setReason("");
            }}
          />
        </View>
      ) : null}
      {canChange && reason !== null ? (
        <View className="gap-1 pt-1">
          <TextInput
            accessibilityLabel="Why does it still hold?"
            placeholder="Why does it still hold?"
            autoFocus
            multiline
            maxLength={REASON_CHARS}
            value={reason}
            onChangeText={setReason}
            className="min-h-12 rounded-2xl border border-border bg-input px-3.5 py-3 font-sans text-sm text-foreground"
          />
          <View className="flex-row flex-wrap gap-x-5">
            <Action
              label="It still holds"
              disabled={pending || reason.trim() === ""}
              onPress={() => {
                if (doubted === null || finding === undefined) return;
                void change({
                  type: "group.false-alarm",
                  groupId: goal.id,
                  seen: seenCheck(doubted),
                  finding,
                  reason: reason.trim(),
                });
              }}
            />
            <Action label="Cancel" disabled={pending} onPress={() => setReason(null)} />
          </View>
        </View>
      ) : null}
      {error ? <Text className="text-sm text-danger-foreground">{error}</Text> : null}
      <Text className="text-xs text-foreground-muted">
        On a computer, this goal can also start a thread to fix it.
      </Text>
    </View>
  );
}

function Action(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      className="min-h-11 justify-center active:opacity-60 disabled:opacity-40"
      onPress={props.onPress}
    >
      <Text className="text-sm text-primary-text">{props.label}</Text>
    </Pressable>
  );
}
