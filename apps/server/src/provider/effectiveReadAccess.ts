export function effectiveReadAccess(
  sandbox: unknown,
):
  | { readonly kind: "full" }
  | { readonly kind: "restricted"; readonly roots: readonly string[] }
  | { readonly kind: "unknown" } {
  if (typeof sandbox !== "object" || sandbox === null || !("type" in sandbox))
    return { kind: "unknown" };
  if (sandbox.type === "dangerFullAccess") return { kind: "full" };

  const access =
    sandbox.type === "readOnly" && "access" in sandbox
      ? sandbox.access
      : sandbox.type === "workspaceWrite" && "readOnlyAccess" in sandbox
        ? sandbox.readOnlyAccess
        : undefined;
  if (typeof access !== "object" || access === null || !("type" in access))
    return { kind: "unknown" };
  if (access.type === "fullAccess") return { kind: "full" };
  if (
    access.type === "restricted" &&
    "readableRoots" in access &&
    Array.isArray(access.readableRoots) &&
    access.readableRoots.every((root): root is string => typeof root === "string")
  )
    return { kind: "restricted", roots: access.readableRoots };
  return { kind: "unknown" };
}
