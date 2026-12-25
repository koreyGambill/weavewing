import * as Context from "effect/Context";

type Refuse = (input: Readonly<Record<string, unknown>>) => string | undefined;

/** Annotates a tool with a check of its raw arguments. Decoding drops what it does not know. */
export const ArgumentRefusal = Context.Reference<Refuse>("weave/mcp/ArgumentRefusal", {
  defaultValue: () => () => undefined,
});

/**
 * Refuses arguments that only other actions of a tool take. The advertised schema shows the
 * arguments of all actions together, so an agent cannot see that its action ignores one.
 */
export const refuseOtherActionsArguments = (
  actions: ReadonlyArray<{
    readonly fields: { readonly action: { readonly literal: string } } & Readonly<
      Record<string, unknown>
    >;
  }>,
): Refuse => {
  const takes = new Map(actions.map(({ fields }) => [fields.action.literal, fields]));
  return (input) => {
    const { action } = input;
    const fields = typeof action === "string" ? takes.get(action) : undefined;
    if (fields === undefined) return undefined;
    const refused = Object.entries(input).flatMap(([name, value]) => {
      if (value == null || name in fields) return [];
      const others = [...takes].flatMap(([other, taken]) => (name in taken ? [other] : []));
      // The server names an argument that no action takes before this check.
      if (others.length === 0) return [];
      return [`"${String(action)}" does not take "${name}"; use it with ${others.join(" or ")}.`];
    });
    return refused.length === 0 ? undefined : `Nothing was changed. ${refused.join(" ")}`;
  };
};
