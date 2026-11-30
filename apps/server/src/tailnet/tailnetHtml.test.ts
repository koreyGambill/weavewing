import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { renderEnvironmentsPage, renderPairingPage } from "./tailnetHtml.ts";

const caller = { login: "me@example.com", nodeName: "phone", address: "100.64.0.9" };

it("names the product Weavewing on the pairing page", () => {
  const pairingUrl = "http://100.64.0.1:3774/pair#token=SECRET";
  const html = renderPairingPage({
    pairing: {
      caller,
      environmentLabel: "Desk",
      pairingUrl,
      appLink: `t3code://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`,
      expiresAt: DateTime.makeUnsafe(0),
    },
    expiresInMinutes: 10,
  });

  expect(html).toContain("Weavewing on this phone");
  expect(html).toContain("Open Weavewing app");
  expect(html).toContain("Weavewing desktop or this browser");
  expect(html).toContain("Open in Weavewing desktop");
  expect(html).toContain("Add environment in the Weavewing app");
  expect(html).not.toContain("T3 Code");
});

it("names the product Weavewing on the environments page", () => {
  const html = renderEnvironmentsPage({ caller, environments: [] });

  expect(html).toContain("any Weavewing server on your machines");
  expect(html).not.toContain("T3 Code");
});
