import { brokenFinding, seenCheck, type GroupCommand } from "@weave/contracts";
import * as Effect from "effect/Effect";
import { GroupService } from "./GroupService.ts";

type Dispatch = GroupService["Service"]["dispatch"];

type Unseen<C> = C extends { readonly seen: unknown } ? Omit<C, "seen" | "finding"> : C;
/** A command on a goal's check may leave out which check the user saw. It is then the current one. */
export type TestGroupCommand = GroupCommand | Unseen<GroupCommand>;

/** The service for tests that act as the user unless they name another actor. */
export const groupsAsUser = Effect.map(GroupService, (service) => {
  const withSeen = Effect.fnUntraced(function* (command: TestGroupCommand) {
    switch (command.type) {
      case "group.keep-checking":
      case "group.stop-checking":
      case "group.check-now":
      case "group.false-alarm": {
        if ("seen" in command) return command as GroupCommand;
        const goal = yield* service
          .goal(command.groupId)
          .pipe(Effect.orElseSucceed(() => undefined));
        const watch = goal?.keepChecking;
        const none = { id: "none", revision: 0 };
        return {
          ...command,
          seen: watch ? seenCheck(watch) : command.type === "group.keep-checking" ? null : none,
          ...(command.type === "group.false-alarm"
            ? { finding: (watch && brokenFinding(watch)?.lookId) ?? "none" }
            : {}),
        } as GroupCommand;
      }
      default:
        return command;
    }
  });
  return {
    ...service,
    dispatch: Effect.fnUntraced(function* (
      input: Omit<Parameters<Dispatch>[0], "commands"> & {
        readonly commands: readonly TestGroupCommand[];
      },
      actor: Parameters<Dispatch>[1] = { kind: "user" },
      registeredExternalId?: Parameters<Dispatch>[2],
      recordingRunId?: Parameters<Dispatch>[3],
      files?: Parameters<Dispatch>[4],
    ) {
      const commands = yield* Effect.forEach(input.commands, withSeen);
      return yield* service.dispatch(
        { ...input, commands },
        actor,
        registeredExternalId,
        recordingRunId,
        files,
      );
    }),
  };
});
