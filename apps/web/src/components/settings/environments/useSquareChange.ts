import { linkableMachines, linkRequestFailureMessage } from "@weave/client-runtime/link-request";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { PeerLinkGrant } from "@weave/client-runtime/state/peerPairingCode";
import type { AuthMcpClientAccess, EnvironmentId, FeedPostChannels } from "@weave/contracts";
import * as Result from "effect/Result";
import { RegistryContext } from "@effect/atom-react";
import { useContext, useRef, useState } from "react";

import { desktopSameHostEnvironmentIds } from "~/connection/desktopLocal";
import { useDesktopLocalBootstraps } from "~/connection/useDesktopLocalBootstraps";
import { authEnvironment } from "~/state/auth";
import { useEnvironments } from "~/state/environments";
import { mintPairingCodeOn } from "~/state/peerPairingCode";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { useAtomCommand } from "~/state/use-atom-command";
import { type RelinkOutcome, runRelink, settleUncertain } from "./relink.logic";
import {
  planSquareChange,
  REACH_LEVEL_LABELS,
  type ReachSquare,
  type SquareChangePlan,
  type SquareTarget,
} from "./reachModel.logic";

type ConfirmablePlan = Exclude<SquareChangePlan, { readonly kind: "blocked" }>;

/** A part of the page that offers changes to a line; a line can show in several at once. */
export type ChangePlace = "map" | "trusted" | "grid" | "detail";

export interface SquareChangeState {
  /** Where this view's requests come from and its confirm strips show; see `changeAt`. */
  readonly place: ChangePlace;
  /** Where each line's latest change was asked for, so its confirm and outcome show only there. */
  readonly placeOf: ReadonlyMap<string, ChangePlace>;
  /** A change waiting for its confirm click, with the sentence that says what it does. */
  readonly pending: { readonly key: string; readonly plan: ConfirmablePlan } | null;
  readonly busyKey: string | null;
  readonly errors: ReadonlyMap<string, string>;
  readonly request: (square: ReachSquare, target: SquareTarget, place?: ChangePlace) => void;
  readonly confirm: () => void;
  readonly cancel: () => void;
  /** Lines whose link may have changed on the target while saving it here failed. */
  readonly uncertain: ReadonlySet<string>;
  readonly linkAgain: (key: string) => void;
  /** Applies at once and settles to the failure, or null. */
  readonly applyNow: (
    square: ReachSquare,
    target: SquareTarget,
    place?: ChangePlace,
  ) => Promise<string | null>;
}

const failureText = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : String(error);
};

const keyOf = (square: ReachSquare) => `${square.from.id}>${square.to.id}`;

/**
 * Changes one "From X to Y" line. Raising or renewing relinks X with a fresh code from Y; removing ends
 * the sessions on Y and forgets the link on X when this app may. A relink that fails once Y may
 * have changed says the access is uncertain and offers to link again.
 */
export function useSquareChange(): SquareChangeState {
  const { environments } = useEnvironments();
  const bootstraps = useDesktopLocalBootstraps();
  const link = useAtomCommand(peerLinkEnvironment.link, { reportFailure: false });
  const unlink = useAtomCommand(peerLinkEnvironment.unlink, { reportFailure: false });
  const revokeClient = useAtomCommand(authEnvironment.revokeClient, { reportFailure: false });
  const setClientFeedChannels = useAtomCommand(authEnvironment.setClientFeedChannels, {
    reportFailure: false,
  });
  const [pending, setPending] = useState<SquareChangeState["pending"]>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [placeOf, setPlaceOf] = useState<ReadonlyMap<string, ChangePlace>>(new Map());
  const setPlace = (key: string, place: ChangePlace) =>
    setPlaceOf((current) =>
      current.get(key) === place ? current : new Map(current).set(key, place),
    );
  const [uncertain, setUncertain] = useState<
    ReadonlyMap<
      string,
      {
        readonly square: ReachSquare;
        readonly target: AuthMcpClientAccess | null;
        readonly feedChannels?: FeedPostChannels;
      }
    >
  >(new Map());
  const registry = useContext(RegistryContext);
  // busyKey disables the buttons only after a render, so a second fast click must be refused here.
  const inFlight = useRef(false);

  const setError = (key: string, message: string | null) =>
    setErrors((current) => {
      const next = new Map(current);
      if (message === null) next.delete(key);
      else next.set(key, message);
      return next;
    });

  const targetUrls = (fromId: EnvironmentId, toId: EnvironmentId) =>
    linkableMachines({
      environments,
      threadEnvironmentId: fromId,
      links: [],
      sameHost: desktopSameHostEnvironmentIds(environments, bootstraps),
    }).find((machine) => machine.environmentId === toId)?.urls ?? [];

  const relink = async (
    square: ReachSquare,
    target: AuthMcpClientAccess,
    feedChannels: FeedPostChannels | undefined,
  ): Promise<RelinkOutcome> => {
    const fromId = square.from.environmentId!;
    const toId = square.to.environmentId!;
    const [url, ...alternateUrls] =
      square.link !== null && square.link.urls.length > 0
        ? square.link.urls
        : targetUrls(fromId, toId);
    const outcome = await runRelink({
      from: square.from.label,
      to: square.to.label,
      current: uncertain.has(keyOf(square))
        ? null
        : square.state.kind !== "level"
          ? { holds: "no access" }
          : square.state.broken === null
            ? { holds: REACH_LEVEL_LABELS[square.state.level] }
            : { broken: square.state.broken === "expired" ? "expired" : "refused" },
      hasAddress: url !== undefined,
      mint: async () => {
        const grant: PeerLinkGrant | null =
          target !== "post-to-feeds"
            ? target
            : feedChannels === undefined
              ? null
              : { access: target, feedChannels, label: square.from.label };
        if (grant === null) return { failure: "Choose the feeds it may post to." };
        const code = await mintPairingCodeOn(toId, grant);
        return Result.isSuccess(code)
          ? { code: code.success }
          : { failure: linkRequestFailureMessage(code.failure) };
      },
      link: async (pairingCode) => {
        const linked = await link({
          environmentId: fromId,
          input: {
            url: url!,
            ...(alternateUrls.length > 0 ? { alternateUrls } : {}),
            expectedEnvironmentId: toId,
            expectedLabel: square.to.label,
            pairingCode,
            access: target,
          },
        });
        return linked._tag === "Success" || isAtomCommandInterrupted(linked)
          ? null
          : { failure: failureText(linked) };
      },
    });
    if (outcome.kind === "uncertain") {
      // Read the source's links again so the page shows what it holds now, not the old level.
      registry.refresh(peerLinkEnvironment.list({ environmentId: fromId, input: {} }));
    }
    // A Post to feeds link's session is tied to its code, so linking again into or out of that
    // level leaves the previous session there; end it here.
    const was = square.state.kind === "level" ? square.state.level : null;
    if (outcome.kind === "done" && (target === "post-to-feeds" || was === "post-to-feeds")) {
      for (const sessionId of square.sessionIds) {
        const revoked = await revokeClient({ environmentId: toId, input: { sessionId } });
        if (revoked._tag === "Failure" && !isAtomCommandInterrupted(revoked)) {
          return {
            kind: "uncertain",
            message: `${square.from.label} linked again, but ${square.to.label} still lists its previous sign-in: ${failureText(revoked)} Remove it in ${square.to.label}'s access list.`,
          };
        }
      }
    }
    return outcome;
  };

  const remove = async (square: ReachSquare) => {
    const toId = square.to.environmentId!;
    const fromId = square.from.environmentId;
    const revokeOnTarget = square.changes.lockedReason === null;
    if (revokeOnTarget) {
      for (const sessionId of square.sessionIds) {
        const revoked = await revokeClient({ environmentId: toId, input: { sessionId } });
        if (revoked._tag === "Failure" && !isAtomCommandInterrupted(revoked)) {
          return `Could not end ${square.from.label}'s access on ${square.to.label}: ${failureText(revoked)}`;
        }
      }
    }
    if (square.link === null || fromId === null) return null;
    const unlinked = await unlink({ environmentId: fromId, input: { environmentId: toId } });
    if (unlinked._tag === "Success" || isAtomCommandInterrupted(unlinked)) return null;
    return revokeOnTarget && square.sessionIds.length > 0
      ? `${square.to.label} no longer accepts ${square.from.label}, but ${square.from.label} still lists the link: ${failureText(unlinked)}`
      : `${square.from.label} could not forget its link: ${failureText(unlinked)}`;
  };

  // Each session behind the line takes the new feeds; the next post it makes sees them.
  const setFeeds = async (square: ReachSquare, feedChannels: FeedPostChannels) => {
    const toId = square.to.environmentId!;
    for (const sessionId of square.sessionIds) {
      const result = await setClientFeedChannels({
        environmentId: toId,
        input: { sessionId, feedChannels },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        return `Could not change ${square.from.label}'s feeds on ${square.to.label}: ${failureText(result)}`;
      }
    }
    return null;
  };

  const run = async (square: ReachSquare, plan: Exclude<SquareChangePlan, { kind: "blocked" }>) => {
    if (inFlight.current) return "Another change is still running.";
    inFlight.current = true;
    const key = keyOf(square);
    setBusyKey(key);
    setError(key, null);
    const settled = await settlePromise((): Promise<RelinkOutcome> =>
      plan.action === "relink"
        ? relink(square, plan.target, plan.feedChannels)
        : (plan.action === "set-feeds" ? setFeeds(square, plan.feedChannels) : remove(square)).then(
            (message) => (message === null ? { kind: "done" } : { kind: "unchanged", message }),
          ),
    );
    // A relink that threw may have stopped after the target changed, so it is left uncertain.
    const outcome: RelinkOutcome =
      settled._tag === "Success"
        ? settled.value
        : {
            kind: plan.action === "relink" ? "uncertain" : "unchanged",
            message: failureText(settled),
          };
    const target = plan.action === "relink" ? plan.target : null;
    const feedChannels = plan.action === "remove" ? undefined : plan.feedChannels;
    setUncertain((current) =>
      settleUncertain(current, key, outcome.kind, {
        square,
        target,
        ...(feedChannels === undefined ? {} : { feedChannels }),
      }),
    );
    inFlight.current = false;
    setBusyKey(null);
    const failure = outcome.kind === "done" ? null : outcome.message;
    setError(key, failure);
    return failure;
  };

  // The square stays in hand until its confirm click, so the confirm acts on what was shown.
  const [pendingSquare, setPendingSquare] = useState<ReachSquare | null>(null);
  const request = (square: ReachSquare, target: SquareTarget, place: ChangePlace = "map") => {
    if (inFlight.current) return;
    const plan = planSquareChange(square, target);
    const key = keyOf(square);
    setPlace(key, place);
    if (plan.kind === "blocked") {
      setError(key, plan.reason);
      return;
    }
    if (plan.kind === "confirm") {
      setError(key, null);
      setPending({ key, plan });
      setPendingSquare(square);
      return;
    }
    setPending(null);
    void run(square, plan);
  };
  const confirm = () => {
    if (inFlight.current || pending === null || pendingSquare === null) return;
    const plan = pending.plan;
    setPending(null);
    setPendingSquare(null);
    void run(pendingSquare, plan);
  };
  const cancel = () => {
    setPending(null);
    setPendingSquare(null);
  };

  // For a caller that already showed what will happen, such as the Connect wizard's summary.
  const applyNow = async (
    square: ReachSquare,
    target: SquareTarget,
    place: ChangePlace = "map",
  ) => {
    setPlace(keyOf(square), place);
    const plan = planSquareChange(square, target);
    if (plan.kind !== "blocked") return run(square, plan);
    setError(keyOf(square), plan.reason);
    return plan.reason;
  };

  // The one way out of an uncertain link: link again at the level that was asked for.
  const linkAgain = (key: string) => {
    const entry = uncertain.get(key);
    if (entry !== undefined && entry.target !== null)
      void run(entry.square, {
        kind: "apply",
        action: "relink",
        target: entry.target,
        ...(entry.feedChannels === undefined ? {} : { feedChannels: entry.feedChannels }),
        sentence: null,
      });
  };

  return {
    place: "map",
    placeOf,
    pending,
    busyKey,
    errors,
    uncertain: new Set(uncertain.keys()),
    request,
    confirm,
    cancel,
    applyNow,
    linkAgain,
  };
}

/** The page's change state as one part of it sees it: its requests are recorded as from there. */
export function changeAt(change: SquareChangeState, place: ChangePlace): SquareChangeState {
  return {
    ...change,
    place,
    request: (square, target) => change.request(square, target, place),
    applyNow: (square, target) => change.applyNow(square, target, place),
  };
}
