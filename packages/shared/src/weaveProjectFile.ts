import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { WeaveProjectFile, WEAVE_PROJECT_FILE_SCHEMA_URL } from "@weave/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const WeaveProjectFileFromJson = fromLenientJson(WeaveProjectFile);

const decodeWeaveProjectFile = Schema.decodeExit(WeaveProjectFileFromJson);

export function parseWeaveProjectFile(contents: string): WeaveProjectFile | null {
  const decoded = decodeWeaveProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildWeaveProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(WeaveProjectFile, { onExcessProperty: "error" });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: WEAVE_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
