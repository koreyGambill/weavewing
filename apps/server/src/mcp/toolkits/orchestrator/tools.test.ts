import { expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";

import { OrchestratorToolkit } from "./tools.ts";

const decodeThreadSend = Schema.decodeUnknownSync(
  OrchestratorToolkit.tools.weave_thread_send.parametersSchema,
);

// Oversized page sizes clamp on decode, so the schema has no `maximum`; Codex also drops
// bounds from its TypeScript view. The description is the only place a model sees a limit.
it("states weave_thread_read page size limits in the parameter descriptions", () => {
  const schema = Tool.getJsonSchema(OrchestratorToolkit.tools.weave_thread_read) as {
    readonly properties: Readonly<Record<string, { readonly description?: string }>>;
  };
  const limits = { limit: "100", runLimit: "50", maxCharsPerItem: "20000" };
  for (const [name, maximum] of Object.entries(limits)) {
    expect(schema.properties[name]?.description, name).toContain(maximum);
  }
});

it("refuses a weave_thread_update whose fields do not fit its action", () => {
  const decode = Schema.decodeUnknownExit(
    OrchestratorToolkit.tools.weave_thread_update.parametersSchema,
  );
  expect(Exit.isFailure(decode({ action: "rename" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "regenerate_title", title: "New" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "add_label" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "rename", title: "New", label: "bug" }))).toBe(true);
  expect(Exit.isSuccess(decode({ action: "remove_label", label: "bug" }))).toBe(true);
  expect(Exit.isSuccess(decode({ action: "rename", title: "New", environmentId: undefined }))).toBe(
    true,
  );
});

it("advertises and decodes no-reply informational sends", () => {
  const tool = OrchestratorToolkit.tools.weave_thread_send;
  const schema = advertisedJsonSchema(tool) as {
    properties: Record<string, { type?: string }>;
    required?: string[];
  };
  expect(schema.properties.reply?.type).toBe("boolean");
  expect(schema.required).not.toContain("reply");
  const decoded = decodeThreadSend({
    threadId: "thread:target",
    message: "FYI: check lock released.",
    reply: false,
  });
  expect(decoded.reply).toBe(false);
});
