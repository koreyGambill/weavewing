import { AuthSettingsWriteScope, EnvironmentId, type AuthSessionState } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  describeUsagePrice,
  parseUsagePriceDraft,
  planUsagePriceRemoval,
  planUsagePriceSave,
  readUsagePriceEnvironment,
  usagePriceAccess,
  usagePriceAlias,
  usagePriceDraft,
  usagePriceEditBlock,
  usagePriceEnvironmentId,
  type UsagePriceDraft,
  type UsagePriceEnvironment,
} from "./usagePriceOverrides";

const sonnet = { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 15 };
const local = {
  inputCostPerMillionTokens: 0.5,
  outputCostPerMillionTokens: 1,
  cacheReadCostPerMillionTokens: 0,
};

const ready: UsagePriceEnvironment = {
  label: "Studio",
  connected: true,
  settings: {
    usagePriceOverrides: { "claude-sonnet": sonnet, "local-llm": local },
    usageModelAliases: { "claude-sonnet-latest": "claude-sonnet" },
  },
  supported: true,
  policy: undefined,
  access: "granted",
};

function draft(values: Partial<UsagePriceDraft>): UsagePriceDraft {
  return { ...usagePriceDraft("new-model"), ...values };
}

it("keeps the draft on its original host when that host disappears", () => {
  const original = EnvironmentId.make("studio");
  const remaining = EnvironmentId.make("office");
  expect(usagePriceEnvironmentId([remaining], original, { environmentId: original })).toBe(
    original,
  );
  expect(usagePriceEnvironmentId([remaining], original, null)).toBe(original);
  expect(usagePriceEnvironmentId([remaining], null, null)).toBe(remaining);
});

it("uses the terminal alias and ignores cycles including paths into a cycle", () => {
  const aliases = { a: "b", b: "a", recent: "a", alias: "older", older: "priced" };
  expect(usagePriceAlias(aliases, "alias")).toBe("priced");
  expect(usagePriceAlias(aliases, "a")).toBeUndefined();
  expect(usagePriceAlias(aliases, "recent")).toBeUndefined();
});

it("keeps dotted model IDs separate when matching a per-model policy lock", () => {
  const environment: UsagePriceEnvironment = {
    ...ready,
    policy: { organization: "Example Corp.", lockedSettings: ["usagePriceOverrides.model"] },
  };
  expect(usagePriceEditBlock(environment, "model")).toMatch(/managed by/);
  expect(usagePriceEditBlock(environment, "model.v2")).toBeNull();
});

it("refuses removal when the model was mapped after confirmation opened", () => {
  expect(
    planUsagePriceRemoval({
      environment: {
        ...ready,
        settings: {
          usagePriceOverrides: { "local-llm": local },
          usageModelAliases: { "local-llm": "claude-sonnet" },
        },
      },
      model: "local-llm",
      price: local,
    }),
  ).toMatchObject({ error: expect.stringMatching(/mapped to claude-sonnet/) });
});

describe("parseUsagePriceDraft", () => {
  it("keeps zero and leaves blank cache rates to the input rate", () => {
    expect(
      parseUsagePriceDraft(
        draft({
          model: "  new-model ",
          inputCostPerMillionTokens: "0",
          outputCostPerMillionTokens: "2,5",
          cacheReadCostPerMillionTokens: "0",
          cacheWriteCostPerMillionTokens: " ",
        }),
      ),
    ).toEqual({
      model: "new-model",
      price: {
        inputCostPerMillionTokens: 0,
        outputCostPerMillionTokens: 2.5,
        cacheReadCostPerMillionTokens: 0,
      },
    });
  });

  it("accepts leading-dot and exponent prices", () => {
    expect(
      parseUsagePriceDraft(
        draft({
          inputCostPerMillionTokens: ".25",
          outputCostPerMillionTokens: "1e1",
          cacheWriteCostPerMillionTokens: "3.75",
        }),
      ),
    ).toEqual({
      model: "new-model",
      price: {
        inputCostPerMillionTokens: 0.25,
        outputCostPerMillionTokens: 10,
        cacheWriteCostPerMillionTokens: 3.75,
      },
    });
  });

  it("rejects a missing model, missing required price, negative, infinite or non-numeric input", () => {
    const valid = { inputCostPerMillionTokens: "1", outputCostPerMillionTokens: "2" };
    expect(parseUsagePriceDraft(draft({ ...valid, model: " " }))).toEqual({
      error: "Enter a model ID.",
    });
    expect(parseUsagePriceDraft(draft({ ...valid, outputCostPerMillionTokens: "" }))).toEqual({
      error: "Enter an output price.",
    });
    for (const bad of ["-1", "1e999", "Infinity", "NaN", "abc", "1.2.3", "$3", "0x10"]) {
      expect(parseUsagePriceDraft(draft({ ...valid, inputCostPerMillionTokens: bad }))).toEqual({
        error: "Input must be a number of dollars, 0 or more.",
      });
    }
    expect(
      parseUsagePriceDraft(draft({ ...valid, cacheReadCostPerMillionTokens: "-0.1" })),
    ).toHaveProperty("error");
  });

  it("round-trips a saved price through the draft", () => {
    expect(parseUsagePriceDraft(usagePriceDraft("local-llm", local))).toEqual({
      model: "local-llm",
      price: local,
    });
  });
});

describe("usagePriceEditBlock", () => {
  it("names each state that stops an edit, in the order the user can act on it", () => {
    expect(usagePriceEditBlock(ready)).toBeNull();
    expect(usagePriceEditBlock({ ...ready, connected: false })).toMatch(/disconnected/);
    expect(usagePriceEditBlock({ ...ready, settings: null })).toMatch(/^Loading prices/);
    expect(usagePriceEditBlock({ ...ready, supported: false })).toBe(
      "Update Studio to edit model prices.",
    );
    expect(usagePriceEditBlock({ ...ready, access: "pending" })).toBe("Checking permissions…");
    expect(usagePriceEditBlock({ ...ready, access: "denied" })).toMatch(/^Read-only access/);
    expect(
      usagePriceEditBlock({
        ...ready,
        policy: { organization: "Example Corp", lockedSettings: ["usagePriceOverrides"] },
      }),
    ).toBe("Managed by Example Corp.");
  });

  it("does not lock every model when the policy locks only one", () => {
    expect(
      usagePriceEditBlock({
        ...ready,
        policy: { organization: "Example Corp", lockedSettings: ["usagePriceOverrides.gpt-x"] },
      }),
    ).toBeNull();
  });
});

describe("usagePriceAccess", () => {
  const session = (scopes: readonly string[]) =>
    ({ authenticated: true, scopes }) as unknown as AuthSessionState;

  it("is pending only while the first session check runs", () => {
    expect(usagePriceAccess(AsyncResult.initial(true))).toBe("pending");
    expect(usagePriceAccess(AsyncResult.initial(false))).toBe("denied");
    expect(usagePriceAccess(AsyncResult.fail(new Error("offline")))).toBe("denied");
  });

  it("grants editing only with the settings write scope", () => {
    expect(usagePriceAccess(AsyncResult.success(session([AuthSettingsWriteScope])))).toBe(
      "granted",
    );
    expect(usagePriceAccess(AsyncResult.success(session([])))).toBe("denied");
  });
});

describe("readUsagePriceEnvironment", () => {
  it("treats a server without the price capability as unsupported", () => {
    const presentation = (capabilities: Record<string, boolean>) => ({
      entry: { target: { label: "Studio" } },
      connection: { phase: "connected" },
      serverConfig: {
        settings: ready.settings,
        environment: { capabilities },
      } as never,
    });
    const session = AsyncResult.initial<AuthSessionState>();
    expect(readUsagePriceEnvironment("Workstation", presentation({}), session).supported).toBe(
      false,
    );
    expect(
      readUsagePriceEnvironment("Workstation", presentation({ usagePriceOverrides: true }), session)
        .supported,
    ).toBe(true);
  });
});

describe("planUsagePriceSave", () => {
  const prices = { inputCostPerMillionTokens: "1", outputCostPerMillionTokens: "4" };

  it("adds a price as a keyed patch naming only that model", () => {
    expect(
      planUsagePriceSave({
        environment: ready,
        draft: draft({ ...prices, model: " new-model " }),
        base: null,
      }),
    ).toEqual({
      patch: {
        usagePriceOverrides: {
          "new-model": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 4 },
        },
      },
    });
  });

  it("edits an existing price without touching other models or mappings", () => {
    const plan = planUsagePriceSave({
      environment: ready,
      draft: { ...usagePriceDraft("local-llm", local), cacheReadCostPerMillionTokens: "" },
      base: { model: "local-llm", price: local },
    });
    expect(plan).toEqual({
      patch: {
        usagePriceOverrides: {
          "local-llm": { inputCostPerMillionTokens: 0.5, outputCostPerMillionTokens: 1 },
        },
      },
    });
    expect(Object.keys((plan as { patch: object }).patch)).toEqual(["usagePriceOverrides"]);
  });

  it("keeps an edited model's ID even if the draft's model text changed", () => {
    expect(
      planUsagePriceSave({
        environment: ready,
        draft: { ...usagePriceDraft("other", sonnet), outputCostPerMillionTokens: "16" },
        base: { model: "claude-sonnet", price: sonnet },
      }),
    ).toEqual({
      patch: {
        usagePriceOverrides: {
          "claude-sonnet": { inputCostPerMillionTokens: 3, outputCostPerMillionTokens: 16 },
        },
      },
    });
  });

  it("saves nothing when an edit leaves the price unchanged", () => {
    expect(
      planUsagePriceSave({
        environment: ready,
        draft: usagePriceDraft("claude-sonnet", sonnet),
        base: { model: "claude-sonnet", price: sonnet },
      }),
    ).toEqual({ patch: null });
  });

  it("refuses a price for a mapped model", () => {
    expect(
      planUsagePriceSave({
        environment: ready,
        draft: draft({ ...prices, model: "claude-sonnet-latest" }),
        base: null,
      }),
    ).toEqual({
      error:
        "claude-sonnet-latest is mapped to claude-sonnet, so it uses that model's price. Change the mapping on web or desktop first.",
    });
  });

  it("refuses adding a model that already has a price", () => {
    expect(
      planUsagePriceSave({
        environment: ready,
        draft: draft({ ...prices, model: "claude-sonnet" }),
        base: null,
      }),
    ).toEqual({ error: "claude-sonnet already has a price. Edit it from the list." });
  });

  it("refuses an edit whose price changed or was removed since the form opened", () => {
    const opened = { model: "claude-sonnet", price: { ...sonnet, outputCostPerMillionTokens: 10 } };
    expect(
      planUsagePriceSave({
        environment: ready,
        draft: usagePriceDraft("claude-sonnet", sonnet),
        base: opened,
      }),
    ).toMatchObject({ error: expect.stringMatching(/changed on Studio/) });
    expect(
      planUsagePriceSave({
        environment: ready,
        draft: usagePriceDraft("gone", sonnet),
        base: { model: "gone", price: sonnet },
      }),
    ).toMatchObject({ error: expect.stringMatching(/was removed on Studio/) });
  });

  it("rechecks connection, permission, capability and managed locks before writing", () => {
    const input = (environment: UsagePriceEnvironment) =>
      planUsagePriceSave({ environment, draft: draft(prices), base: null });
    expect(input({ ...ready, connected: false })).toHaveProperty("error");
    expect(input({ ...ready, access: "denied" })).toHaveProperty("error");
    expect(input({ ...ready, supported: false })).toHaveProperty("error");
    expect(input({ ...ready, settings: null })).toHaveProperty("error");
    expect(
      input({
        ...ready,
        policy: { organization: "Example Corp", lockedSettings: ["usagePriceOverrides.new-model"] },
      }),
    ).toEqual({ error: "new-model's price is managed by Example Corp." });
  });

  it("reports a parse error before any write", () => {
    expect(
      planUsagePriceSave({
        environment: ready,
        draft: draft({ ...prices, outputCostPerMillionTokens: "-2" }),
        base: null,
      }),
    ).toEqual({ error: "Output must be a number of dollars, 0 or more." });
  });
});

describe("planUsagePriceRemoval", () => {
  it("removes one model with a null entry", () => {
    expect(planUsagePriceRemoval({ environment: ready, model: "local-llm", price: local })).toEqual(
      { patch: { usagePriceOverrides: { "local-llm": null } } },
    );
  });

  it("does nothing when the price is already gone, and refuses one that changed", () => {
    expect(planUsagePriceRemoval({ environment: ready, model: "gone", price: sonnet })).toEqual({
      patch: null,
    });
    expect(
      planUsagePriceRemoval({
        environment: ready,
        model: "claude-sonnet",
        price: { ...sonnet, inputCostPerMillionTokens: 1 },
      }),
    ).toMatchObject({ error: expect.stringMatching(/changed on Studio/) });
  });

  it("refuses removal when the environment cannot be edited", () => {
    expect(
      planUsagePriceRemoval({
        environment: { ...ready, access: "denied" },
        model: "local-llm",
        price: local,
      }),
    ).toHaveProperty("error");
    expect(
      planUsagePriceRemoval({
        environment: {
          ...ready,
          policy: {
            organization: "Example Corp",
            lockedSettings: ["usagePriceOverrides.local-llm"],
          },
        },
        model: "local-llm",
        price: local,
      }),
    ).toEqual({ error: "local-llm's price is managed by Example Corp." });
  });
});

describe("describeUsagePrice", () => {
  it("shows an explicit zero and a blank cache rate as the input rate", () => {
    expect(describeUsagePrice(local)).toBe(
      "Input $0.5 · Output $1 · Cache read $0 · Cache write at input rate",
    );
  });
});
