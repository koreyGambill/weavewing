import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ALL_THREADS_SCOPE,
  CURRENT_THREAD_SCOPE,
  openerThreadScope,
  scopedThreadRef,
} from "./panelThreadScope";

const ref = (id: string) => scopeThreadRef("env-1" as EnvironmentId, ThreadId.make(id));

describe("scopedThreadRef", () => {
  it("lists the attached thread for current, and every thread with none attached", () => {
    expect(scopedThreadRef(CURRENT_THREAD_SCOPE, ref("a"))).toEqual(ref("a"));
    expect(scopedThreadRef(CURRENT_THREAD_SCOPE, null)).toBeNull();
  });

  it("keeps a picked thread and All threads whatever thread is attached", () => {
    const picked = { kind: "thread", thread: ref("b") } as const;
    expect(scopedThreadRef(picked, ref("a"))).toEqual(ref("b"));
    expect(scopedThreadRef(picked, ref("c"))).toEqual(ref("b"));
    expect(scopedThreadRef(ALL_THREADS_SCOPE, ref("a"))).toBeNull();
  });
});

describe("openerThreadScope", () => {
  it("opens on the attached thread when the opener names none or names that thread", () => {
    expect(openerThreadScope(null, ref("a"))).toEqual(CURRENT_THREAD_SCOPE);
    expect(openerThreadScope(ref("a"), ref("a"))).toEqual(CURRENT_THREAD_SCOPE);
  });

  it("picks the named thread when the panel attaches to another, such as a side chat", () => {
    expect(openerThreadScope(ref("a"), ref("side"))).toEqual({ kind: "thread", thread: ref("a") });
    expect(openerThreadScope(ref("a"), null)).toEqual({ kind: "thread", thread: ref("a") });
  });
});
