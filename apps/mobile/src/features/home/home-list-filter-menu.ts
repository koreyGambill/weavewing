import type { SidebarFilterKindId } from "@weave/client-runtime/state/sidebar-filters";
import {
  type EnvironmentAccents,
  resolveEnvironmentAccent,
} from "@weave/client-runtime/environment-accents";
import {
  threadLabelAccent,
  type ThreadLabelColors,
} from "@weave/client-runtime/thread-label-colors";
import type { EnvironmentId } from "@weave/contracts";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function homeListFilterEnvironments(environments: ReadonlyArray<WorkspaceEnvironment>) {
  return Arr.sort(
    environments
      .filter((environment) => environment.isEnabled)
      .map((environment) => ({
        environmentId: environment.environmentId,
        label: environment.environmentLabel,
        connectionState: environment.connectionState,
      })),
    Order.mapInput(Order.String, (environment: { readonly label: string }) => environment.label),
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
}

/** One submenu per kind of value, as in the desktop's filter. A tap turns a value on or off. */
export function buildHomeListFilterMenuItems(props: {
  readonly arcs: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly labels: readonly string[];
  readonly providers: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
  readonly isOn: (kind: SidebarFilterKindId, id: string) => boolean;
  readonly toggle: (kind: SidebarFilterKindId, id: string) => void;
  readonly labelColors?: ThreadLabelColors;
  readonly appearance?: "light" | "dark";
  readonly environmentAccents?: EnvironmentAccents;
}): AppBarMenuItem[] {
  const appearance = props.appearance ?? "light";
  const section = (
    kind: SidebarFilterKindId,
    title: string,
    values: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly color?: string | undefined;
    }>,
  ): AppBarMenuItem[] =>
    values.length === 0
      ? []
      : [
          {
            id: kind,
            title,
            items: values.map(({ id, name, color }) => ({
              id: `${kind}:${id}`,
              title: name,
              ...(color === undefined ? {} : { icon: "circle.fill", iconColor: color }),
              selected: props.isOn(kind, id),
              onPress: () => props.toggle(kind, id),
            })),
          },
        ];
  return [
    ...section("arc", "Arc", props.arcs),
    ...section(
      "label",
      "Label",
      props.labels.map((label) => ({
        id: label,
        name: label,
        color: threadLabelAccent(label, props.labelColors)[appearance],
      })),
    ),
    ...section(
      "project",
      "Project",
      props.projects.map(({ key, label }) => ({ id: key, name: label })),
    ),
    ...section("provider", "Provider", props.providers),
    ...section(
      "computer",
      "Computer",
      props.environments.map(({ environmentId, label }) => ({
        id: environmentId,
        name: label,
        color: resolveEnvironmentAccent(props.environmentAccents, environmentId)?.[appearance],
      })),
    ),
  ];
}
