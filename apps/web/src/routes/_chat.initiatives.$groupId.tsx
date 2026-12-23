import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { createFileRoute } from "@tanstack/react-router";
import * as Schema from "effect/Schema";

import { redirectLegacyInitiativeLink } from "../legacyToolLinks";

const isEnvironmentId = Schema.is(EnvironmentId);
const isThreadId = Schema.is(ThreadId);

export const Route = createFileRoute("/_chat/initiatives/$groupId")({
  validateSearch: (search: Record<string, unknown>) => ({
    ...(typeof search.goal === "string" ? { goal: search.goal } : {}),
    ...(isEnvironmentId(search.initiativeEnvironment)
      ? { initiativeEnvironment: search.initiativeEnvironment }
      : {}),
    ...(isEnvironmentId(search.returnEnvironment) && isThreadId(search.returnThread)
      ? { returnEnvironment: search.returnEnvironment, returnThread: search.returnThread }
      : {}),
  }),
  beforeLoad: ({ params, search, preload }) =>
    redirectLegacyInitiativeLink(
      params.groupId,
      search.goal,
      search.initiativeEnvironment,
      search.returnEnvironment && search.returnThread
        ? scopeThreadRef(search.returnEnvironment, search.returnThread)
        : null,
      preload,
    ),
});
