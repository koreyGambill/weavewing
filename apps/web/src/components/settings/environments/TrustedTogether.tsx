import { cn } from "~/lib/utils";

import { Badge } from "../../ui/badge";
import { SettingsSection } from "../settingsLayout";
import { RenewButton, renewalAlert, SquareChangeStatus } from "./LevelControls";
import { type ReachModel, type ReachSquare, squareKey } from "./reachModel.logic";
import { changeAt, type SquareChangeState } from "./useSquareChange";

const isFullAccess = (square: ReachSquare | undefined): square is ReachSquare =>
  square?.state.kind === "level" && square.state.level === "full-access";

const isExpired = (square: ReachSquare) =>
  square.state.kind === "level" && square.state.broken === "expired";

/** Pairs of servers with Full access both ways that would be trusted but for an expired link. */
function expiredPairs(model: ReachModel) {
  const servers = model.columns.filter((party) => party.kind === "server");
  return servers.flatMap((left, index) =>
    servers.slice(index + 1).flatMap((right) => {
      const there = model.squares.get(squareKey(left.id, right.id));
      const back = model.squares.get(squareKey(right.id, left.id));
      if (!isFullAccess(there) || !isFullAccess(back)) return [];
      const both = [there, back];
      if (
        both.some(
          (square) => square.state.kind === "level" && square.state.broken === "unauthorized",
        )
      ) {
        return [];
      }
      const expired = both.filter(isExpired);
      return expired.length === 0 ? [] : [{ left, right, expired }];
    }),
  );
}

/** The groups of servers with Full access to each other both ways; derived, never set. */
export function TrustedTogether({
  model,
  change: pageChange,
}: {
  readonly model: ReachModel;
  readonly change: SquareChangeState;
}) {
  const change = changeAt(pageChange, "trusted");
  const pairs = expiredPairs(model);
  return (
    <SettingsSection title="Trusted together">
      {model.trusted.length > 0 || pairs.length === 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 sm:px-4">
          {model.trusted.length === 0 ? (
            <span className="text-sm text-muted-foreground">
              No servers have Full access to each other both ways.
            </span>
          ) : (
            model.trusted.map((group) => (
              <span key={group.map((party) => party.id).join("+")} className="flex gap-1.5">
                {group.map((party) => (
                  <Badge key={party.id} variant="success" size="lg">
                    {party.label}
                  </Badge>
                ))}
              </span>
            ))
          )}
          {model.trusted.length > 0 ? (
            <span className="ml-auto text-xs text-muted-foreground">
              Full access to each other, both ways
            </span>
          ) : null}
        </div>
      ) : null}
      {pairs.length > 0 ? (
        <ul className={cn("space-y-2 px-3 pb-2.5 sm:px-4", model.trusted.length === 0 && "pt-2.5")}>
          {pairs.map(({ left, right, expired }) => (
            <li key={`${left.id}+${right.id}`} className="text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  {left.label} and {right.label}:{" "}
                  <span className="text-warning-foreground">
                    {expired.length === 2
                      ? "the links both ways expired"
                      : `the link from ${expired[0]!.from.label} expired`}
                  </span>
                </span>
                {expired.map((square) =>
                  renewalAlert(square, change)?.offer?.kind === "renew" ? (
                    <RenewButton
                      key={squareKey(square.from.id, square.to.id)}
                      change={change}
                      square={square}
                    />
                  ) : null,
                )}
              </div>
              {expired.map((square) => {
                const offer = renewalAlert(square, change)?.offer;
                return (
                  <div key={squareKey(square.from.id, square.to.id)}>
                    {offer?.kind === "elsewhere" ? (
                      <p className="mt-1 text-xs text-muted-foreground">{offer.advice}</p>
                    ) : null}
                    <SquareChangeStatus change={change} square={square} />
                  </div>
                );
              })}
            </li>
          ))}
        </ul>
      ) : null}
    </SettingsSection>
  );
}
