import {
  type EnvironmentAccents,
  resolveEnvironmentAccent,
} from "@weave/client-runtime/environment-accents";
import { threadLabelAccent } from "@weave/client-runtime/state/sidebar-grouping";
import type { EnvironmentId } from "@weave/contracts";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { ENVIRONMENT_ACCENT_DOT_SOURCES } from "../../lib/environmentAccentDots.generated";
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

export function buildHomeListFilterMenuItems(props: {
  readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly labels?: readonly string[];
  readonly selectedLabel?: string | null;
  readonly appearance?: "light" | "dark";
  readonly environmentAccents?: EnvironmentAccents;
  readonly onLabelChange?: (label: string | null) => void;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
}): AppBarMenuItem[] {
  const items: AppBarMenuItem[] = [
    {
      id: "environment",
      title: "Environment",
      items: [
        {
          id: "environment:all",
          title: "All environments",
          subtitle: "Show threads from every environment",
          selected: props.selectedEnvironmentId === null,
          onPress: () => props.onEnvironmentChange(null),
        },
        ...props.environments.map((environment) => {
          const accent = resolveEnvironmentAccent(
            props.environmentAccents,
            environment.environmentId,
          );
          return {
            id: `environment:${environment.environmentId}`,
            title: environment.label,
            ...(accent
              ? {
                  icon: "circle.fill",
                  iconColor: accent[props.appearance ?? "light"],
                  iconSource:
                    ENVIRONMENT_ACCENT_DOT_SOURCES[accent.name][props.appearance ?? "light"],
                }
              : {}),
            selected: props.selectedEnvironmentId === environment.environmentId,
            onPress: () => props.onEnvironmentChange(environment.environmentId),
          };
        }),
      ],
    },
  ];

  if (props.projects.length > 0) {
    items.push({
      id: "project",
      title: "Project",
      items: [
        {
          id: "project:all",
          title: "All projects",
          subtitle: "Show threads from every project",
          selected: props.selectedProjectKey === null,
          onPress: () => props.onProjectChange(null),
        },
        ...props.projects.map((project) => ({
          id: `project:${project.key}`,
          title: project.label,
          selected: props.selectedProjectKey === project.key,
          onPress: () => props.onProjectChange(project.key),
        })),
      ],
    });
  }

  const labels = buildThreadLabelFilterMenuItems(
    props.labels ?? [],
    props.selectedLabel ?? null,
    props.onLabelChange,
    props.appearance,
  );
  if (labels.length > 0) items.push({ id: "label", title: "Labels", items: labels });

  return items;
}

export function buildThreadLabelFilterMenuItems(
  labels: readonly string[],
  selectedLabel: string | null,
  onChange: ((label: string | null) => void) | undefined,
  appearance: "light" | "dark" = "light",
): AppBarMenuItem[] {
  if (onChange === undefined || (labels.length === 0 && selectedLabel === null)) return [];
  return [
    {
      id: "label:all",
      title: "All labels",
      selected: selectedLabel === null,
      onPress: () => onChange(null),
    },
    ...labels.map((label) => ({
      id: `label:name:${label}`,
      title: label,
      icon: "circle.fill",
      iconColor: threadLabelAccent(label)[appearance],
      selected: selectedLabel === label,
      onPress: () => onChange(label),
    })),
  ];
}
