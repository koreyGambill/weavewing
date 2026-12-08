import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, XwingEnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as DevelopmentEnvironments from "../../../developmentEnvironments/DevelopmentEnvironments.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as XwingEnvironmentPull from "../../../peer/XwingEnvironmentPull.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as XwingHandlers from "./handlers.ts";
import { XwingToolkit } from "./tools.ts";

const listWithoutProject = (client: McpInvocationContext.McpClientCaller | undefined) =>
  Effect.gen(function* () {
    const toolkit = yield* XwingToolkit;
    const results = yield* toolkit
      .handle("weave_xwing_environment_list", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    return { result: results.at(-1)?.result };
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(XwingHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(McpInvocationContext.McpInvocationContext, {
              environmentId: EnvironmentId.make("box"),
              requestNamespace: "xwing:list",
              thread: undefined,
              client,
              capabilities: new Set(["orchestration" as const]),
              issuedAt: 0,
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({}),
            Layer.mock(XwingEnvironmentPull.XwingEnvironmentPull)({}),
            Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({
              listCheckouts: (input) =>
                Effect.succeed(
                  input.projectId === undefined
                    ? [
                        {
                          xwingEnvironmentId: XwingEnvironmentId.make("0f0e0d0c"),
                          name: "every environment",
                          repositoryName: "app",
                          branch: "feature",
                          checkoutPath: "/home/user/.xwing/envs/2064/app",
                        },
                      ]
                    : [],
                ),
            }),
            NodeCrypto.layer,
          ),
        ),
      ),
    ),
  );

it.effect("lists every environment only for a linked machine's server", () =>
  Effect.gen(function* () {
    const linked = yield* listWithoutProject({
      sessionId: "laptop-session",
      label: "Laptop",
      access: "auto",
      linked: true,
    });
    expect(linked.result).toMatchObject([{ name: "every environment" }]);

    const outside = yield* listWithoutProject({
      sessionId: "script-session",
      label: "Script",
      access: "full-access",
    });
    expect(outside.result).toMatchObject({ code: "target_required" });
    const inProcess = yield* listWithoutProject(undefined);
    expect(inProcess.result).toMatchObject({ code: "target_required" });
  }),
);
