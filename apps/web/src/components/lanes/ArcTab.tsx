import { useRouter } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { ArcPage } from "../initiative/ArcPage";
import { backToArcList, pushArcPlace } from "../initiative/arcHistory";
import { arcPlace, arcSection, type ArcSection } from "../initiative/arcSection";
import { createArcViews } from "../initiative/arcView.logic";
import { useInitiativesEnabled } from "../initiative/state";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { LanesPage, type LanesPlace, type Room } from "./LanesPage";
import { useLanesChoice } from "./lanesState";

/**
 * The Arc tab: its list, or the lanes. A goal or an arc opened from the lanes is the same page the
 * list opens, and going back returns to the lanes as they were.
 */
export function ArcTab(props: ComponentProps<typeof ArcPage>) {
  const { section, inHistory, onLinkShown, onSection } = props;
  const router = useRouter();
  const enabled = useInitiativesEnabled();
  const [choice, setChoice] = useLanesChoice();
  const [place, setPlace] = useState<LanesPlace>({ search: "", full: new Set() });
  const [readViews] = useState(createArcViews);
  const [room, setRoom] = useState<Room | null>(null);
  const scrolled = useRef(0);
  const scrolledTo = useStableCallback(() => scrolled.current);
  /** An arc that a link asked for, which only the list can show. */
  const [linked, setLinked] = useState<ArcSection | null>(null);
  if (onLinkShown && linked !== section) setLinked(section);
  if (!enabled) return <ArcPage {...props} />;

  const lanes = choice.shows === "lanes";
  const opened = section !== null && arcPlace(section).view.kind !== "list";
  const listed = props.addsGoal === true || (section !== null && linked === section);

  function show(next: ArcSection) {
    if (inHistory) pushArcPlace(router, next, true);
    onSection(next);
  }
  function toLanes() {
    setLinked(null);
    // A link whose arc never came must not hold the lanes back.
    onLinkShown?.();
    if (!opened || (inHistory && backToArcList(router))) return;
    const { environmentId, groupId } = arcPlace(section);
    onSection(groupId === null ? null : arcSection(environmentId, groupId));
  }

  if (lanes && !opened && !listed)
    return (
      <LanesPage
        leading={<Shows shows="lanes" onShows={(shows) => setChoice({ ...choice, shows })} />}
        {...{ readViews, room }}
        onRoom={setRoom}
        place={place}
        scrolledTo={scrolledTo}
        onScrolled={(top) => {
          scrolled.current = top;
        }}
        onPlace={setPlace}
        onArc={({ environmentId, initiative }) =>
          show(arcSection(environmentId, initiative.id, { kind: "summary" }))
        }
        onGoal={({ environmentId, arc, goal }) =>
          show(arcSection(environmentId, arc.id, { kind: "goal", id: goal.id }))
        }
      />
    );
  return (
    <div className="@container/arc-tab flex min-h-0 min-w-0 flex-1 flex-col">
      {lanes ? (
        // A narrow page has its own way back beside what it opened.
        <div className={cn("shrink-0 px-2 pb-1", opened && "hidden @min-[44rem]/arc-tab:block")}>
          <Button size="xs" variant="ghost" onClick={toLanes}>
            <ChevronLeftIcon />
            Lanes
          </Button>
        </div>
      ) : (
        <div className="shrink-0 px-3 pb-2">
          <Shows
            shows="list"
            onShows={(shows) => {
              setChoice({ ...choice, shows });
              toLanes();
            }}
          />
        </div>
      )}
      <ArcPage {...props} {...(lanes ? { backLabel: "Lanes" } : {})} />
    </div>
  );
}

function Shows({
  shows,
  onShows,
}: {
  shows: "list" | "lanes";
  onShows: (shows: "list" | "lanes") => void;
}) {
  return (
    <ToggleGroup
      aria-label="Show arcs as"
      variant="segmented"
      value={[shows]}
      onValueChange={([next]) => {
        if (next === "list" || next === "lanes") onShows(next);
      }}
    >
      <Toggle value="list">List</Toggle>
      <Toggle value="lanes">Lanes</Toggle>
    </ToggleGroup>
  );
}
