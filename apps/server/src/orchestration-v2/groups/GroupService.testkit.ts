import * as Effect from "effect/Effect";
import { GroupService } from "./GroupService.ts";

type Dispatch = GroupService["Service"]["dispatch"];

/** The service for tests that act as the user unless they name another actor. */
export const groupsAsUser = Effect.map(GroupService, (service) => ({
  ...service,
  dispatch: (
    input: Parameters<Dispatch>[0],
    actor: Parameters<Dispatch>[1] = { kind: "user" },
    registeredExternalId?: Parameters<Dispatch>[2],
    recordingRunId?: Parameters<Dispatch>[3],
    files?: Parameters<Dispatch>[4],
  ) => service.dispatch(input, actor, registeredExternalId, recordingRunId, files),
}));
