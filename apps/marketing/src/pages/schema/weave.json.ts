import type { APIRoute } from "astro";

import { buildWeaveProjectFileJsonSchema } from "@weave/shared/weaveProjectFile";

export const GET: APIRoute = () =>
  new Response(`${JSON.stringify(buildWeaveProjectFileJsonSchema(), null, 2)}\n`, {
    headers: { "Content-Type": "application/json" },
  });
