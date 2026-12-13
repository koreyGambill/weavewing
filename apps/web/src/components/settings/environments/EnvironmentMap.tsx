import { Tabs } from "@base-ui/react/tabs";
import { ArrowLeftIcon, ArrowRightIcon, LaptopIcon, ServerIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../ui/button";
import { SettingsSection } from "../settingsLayout";
import {
  ArrivalTag,
  RenewButton,
  renewalAlert,
  SquareChangeStatus,
  SquareGlyph,
  squareSentence,
} from "./LevelControls";
import {
  APP_PARTY_ID,
  REACH_LEVEL_LABELS,
  squareKey,
  type ReachModel,
  type ReachParty,
  type ReachSquare,
} from "./reachModel.logic";
import { changeAt, type SquareChangeState } from "./useSquareChange";

/** The squares a source's tab lists: both directions with every other column. */
function routesOf(model: ReachModel, source: ReachParty) {
  return model.columns
    .filter((party) => party.id !== source.id)
    .map((party) => ({
      party,
      outbound: model.squares.get(squareKey(source.id, party.id)),
      inbound: model.squares.get(squareKey(party.id, source.id)),
    }));
}

export function EnvironmentMap({
  model,
  change: pageChange,
}: {
  readonly model: ReachModel;
  readonly change: SquareChangeState;
}) {
  const change = changeAt(pageChange, "map");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const sources = model.rows.filter((party) => party.kind === "app" || party.kind === "server");
  const needsRenewal = (party: ReachParty) =>
    routesOf(model, party).some(({ outbound, inbound }) =>
      [outbound, inbound].some((square) => square && renewalAlert(square, change) !== null),
    );
  // Until a tab is picked, open where a link needs renewing so no tab hides it.
  const source =
    sources.find((party) => party.id === selectedId) ??
    sources.find((party) => party.id === APP_PARTY_ID && needsRenewal(party)) ??
    sources.find(needsRenewal) ??
    sources.find((party) => party.id === APP_PARTY_ID) ??
    sources[0];
  if (!source || model.columns.length === 0) return null;
  const routes = routesOf(model, source);

  return (
    <SettingsSection title="Environment map">
      <div className="px-3 py-3 sm:px-4">
        <Tabs.Root value={source.id} onValueChange={(value) => setSelectedId(String(value))}>
          <Tabs.List className="flex flex-wrap gap-2" aria-label="Map focus">
            {sources.map((party) => (
              <Tabs.Tab
                key={party.id}
                value={party.id}
                render={
                  <Button size="sm" variant={party.id === source.id ? "secondary" : "ghost"} />
                }
              >
                {party.kind === "app" ? <LaptopIcon /> : <ServerIcon />}
                {party.label}
                {needsRenewal(party) ? (
                  <span
                    role="img"
                    aria-label="a link needs renewing"
                    className="size-1.5 shrink-0 rounded-full bg-warning"
                  />
                ) : null}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          <Tabs.Panel value={source.id} className="mt-3">
            {routes.length === 0 ? (
              <p className="text-sm text-muted-foreground">No other servers in this map.</p>
            ) : (
              <ul
                className="space-y-2 border-l border-border pl-3"
                aria-label={`Routes for ${source.label}`}
              >
                {routes.map(({ party, outbound, inbound }) => (
                  <li
                    key={party.id}
                    className="rounded-lg border border-border bg-muted/30 px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="flex min-w-32 items-center gap-2 text-sm font-medium">
                        <ServerIcon aria-hidden className="size-4 text-muted-foreground" />
                        {party.label}
                      </span>
                      {outbound && <MapRoute square={outbound} inbound={false} change={change} />}
                      {inbound && <MapRoute square={inbound} inbound change={change} />}
                    </div>
                    {[outbound, inbound].map((square) =>
                      square ? (
                        <RouteFooter
                          key={squareKey(square.from.id, square.to.id)}
                          square={square}
                          change={change}
                        />
                      ) : null,
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Tabs.Panel>
        </Tabs.Root>
      </div>
    </SettingsSection>
  );
}

function MapRoute({
  square,
  inbound,
  change,
}: {
  readonly square: ReachSquare;
  readonly inbound: boolean;
  readonly change: SquareChangeState;
}) {
  const Arrow = inbound ? ArrowLeftIcon : ArrowRightIcon;
  const { state } = square;
  const alert = renewalAlert(square, change);
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="sr-only">{squareSentence(square)}</span>
      <Arrow aria-hidden className="size-3.5" />
      <span aria-hidden className="flex items-center gap-1">
        <SquareGlyph state={state} />
        {state.kind === "level" ? REACH_LEVEL_LABELS[state.level] : null}
      </span>
      {alert !== null ? <span className="text-warning-foreground">{alert.text}</span> : null}
      <ArrivalTag square={square} />
      {alert?.offer?.kind === "renew" ? <RenewButton change={change} square={square} /> : null}
    </span>
  );
}

/** Where a route says why it cannot renew here, and where its Renew confirms or fails. */
function RouteFooter({
  square,
  change,
}: {
  readonly square: ReachSquare;
  readonly change: SquareChangeState;
}) {
  const offer = renewalAlert(square, change)?.offer;
  return (
    <>
      {offer?.kind === "elsewhere" ? (
        <p className="mt-1 text-xs text-muted-foreground">{offer.advice}</p>
      ) : null}
      <SquareChangeStatus change={change} square={square} />
    </>
  );
}
