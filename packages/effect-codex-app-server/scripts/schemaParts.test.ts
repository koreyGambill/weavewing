import { assert, describe, it } from "@effect/vitest";

import {
  assertSchemaPartLength,
  MAX_SCHEMA_PART_LENGTH,
  splitSchemaEntries,
} from "./schemaParts.ts";

describe("splitSchemaEntries", () => {
  it("keeps the definitions of one upstream file in one part", () => {
    const entries = new Map([
      ["Alpha__Item", "alpha item"],
      ["Beta", "beta code!"],
      ["Alpha", "alpha code"],
    ]);
    const schemas = {
      Alpha: { properties: { item: { $ref: "#/components/schemas/Alpha__Item" } } },
      Alpha__Item: { type: "string" },
      Beta: { type: "string" },
    };

    assert.deepStrictEqual(splitSchemaEntries(entries, schemas, 2), [
      ["alpha item", "alpha code"],
      ["beta code!"],
    ]);
  });

  it.each([1, 2])("refuses a reference to another upstream file with %i part(s)", (partCount) => {
    const entries = new Map([
      ["Beta", "export const Beta = Schema.String;"],
      ["Alpha", "export const Alpha = Schema.Struct({ beta: Beta });"],
    ]);
    const schemas = {
      Alpha: { type: "object", properties: { beta: { $ref: "#/components/schemas/Beta" } } },
      Beta: { type: "string" },
    };

    assert.throws(
      () => splitSchemaEntries(entries, schemas, partCount),
      /Alpha refers to Beta, which comes from another upstream schema file/,
    );
  });
});

describe("assertSchemaPartLength", () => {
  it("refuses only a part over the limit", () => {
    assertSchemaPartLength("schema-1.gen.ts", "x".repeat(MAX_SCHEMA_PART_LENGTH));
    assert.throws(
      () => assertSchemaPartLength("schema-1.gen.ts", "x".repeat(MAX_SCHEMA_PART_LENGTH + 1)),
      /schema-1\.gen\.ts has 1100001 characters.*Raise SCHEMA_PART_COUNT/,
    );
  });
});
