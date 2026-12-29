import { Link, useNavigate } from "@tanstack/react-router";
import { distinctEnvironmentLabel } from "@weave/client-runtime/environment-labels";
import { type EnvironmentId, GitStarterMode } from "@weave/contracts";
import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useEnvironments } from "../../state/environments";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { type MachineCapability, searchableSetting } from "./settingsSearch";
import { machineOffers } from "./useAvailableSettingsSearchItems";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { APP_BASE_NAME } from "~/branding";

/** Features still settling in. */
export function LabsSettingsPanel() {
  return (
    <SettingsPageContainer>
      <SettingsSection id="beta" title="Beta">
        <InitiativesRow />
        <GoalPlansRow />
        <LinkedEnvironmentsRow />
        <PromptSuggestionsRow />
        <SimlockHostsRow />
        <FastWorktreeCheckoutRow />
        <GitStarterRow />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function LinkedEnvironmentsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("linked-environments-beta")}
      settingKeys={["linkedEnvironmentsEnabled"]}
      description={
        <>
          Let agents here work on your other machines, and theirs here. Turn it on for each machine,
          then link them in{" "}
          <Link to="/settings/connections" className="underline underline-offset-2">
            Environments
          </Link>
          . While off, nothing new starts over a link; running tasks finish.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["linkedEnvironmentsEnabled"]}
          checked={settings.linkedEnvironmentsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ linkedEnvironmentsEnabled: Boolean(checked) })
          }
          aria-label="Linked environments"
        />
      }
    />
  );
}

function GoalPlansRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("goal-plans")}
      settingKeys={["goalPlansEnabled"]}
      description="Let agents plan a goal's phases, for example because a skill asks for a skeptical review. Planned phases stay apart from what has happened, and only a recorded result takes one out of the plan."
      control={
        <ScopedSwitch
          settingKeys={["goalPlansEnabled"]}
          checked={settings.goalPlansEnabled}
          onCheckedChange={(checked) => updateSettings({ goalPlansEnabled: Boolean(checked) })}
          aria-label="Planned phases"
        />
      }
    />
  );
}

function PromptSuggestionsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("prompt-suggestions-beta")}
      settingKeys={["promptSuggestionsEnabled"]}
      description="Show a predicted next message in the empty composer after a Claude or Codex turn. Tab uses it. Each is an extra cached request on your plan. Needs Codex 0.165+. Claude threads update on restart."
      control={
        <ScopedSwitch
          settingKeys={["promptSuggestionsEnabled"]}
          checked={settings.promptSuggestionsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ promptSuggestionsEnabled: Boolean(checked) })
          }
          aria-label="Suggest next prompt"
        />
      }
    />
  );
}

function SimlockHostsRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("simlock-hosts")}
      settingKeys={["simlockDeviceHostsEnabled"]}
      description={
        <>
          Let the Device panel lease simulators and emulators from your own{" "}
          <a
            href="https://incubator.callstack.com/simlock/"
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            Simlock
          </a>{" "}
          pool, added in{" "}
          <Link to="/settings/devices" className="underline underline-offset-2">
            Devices
          </Link>
          . An alpha that may change or break. {APP_BASE_NAME} never installs Simlock.
        </>
      }
      control={
        <ScopedSwitch
          settingKeys={["simlockDeviceHostsEnabled"]}
          checked={settings.simlockDeviceHostsEnabled}
          onCheckedChange={(checked) =>
            updateSettings({ simlockDeviceHostsEnabled: Boolean(checked) })
          }
          aria-label="Simlock device hosts"
        />
      }
    />
  );
}

/**
 * Row props for a setting only some machines have: none when no connected machine has it, and a way
 * to one that has it while the chosen scope can't use it.
 */
function useMachineRow(
  id: "worktree-fast-checkout" | "git-starter",
  setting: MachineCapability,
  system: string,
  control: ReactNode,
) {
  const { scope, connectedEnvironments } = useSettingsScope();
  const { environments } = useEnvironments();
  const machines = environments.filter((environment) => machineOffers(environment, setting));
  if (machines.length === 0) return null;
  const isProject = scope.kind === "project" || scope.kind === "checkout";
  const allOffer =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every((environment) => machineOffers(environment, setting));
  const row = searchableSetting(id);
  if (allOffer && !isProject) {
    return { ...row, serverScoped: true, settingKeys: [setting], control };
  }
  return {
    ...row,
    control: (
      <ShowForMachine
        targetId={id}
        reason={allOffer ? "Not set per project." : `Works on ${system} only.`}
        machines={machines.map((machine) => ({
          id: machine.environmentId,
          label: distinctEnvironmentLabel(machine, environments),
        }))}
      />
    ),
  };
}

function ShowForMachine(props: {
  targetId: string;
  reason: string;
  machines: ReadonlyArray<{ readonly id: EnvironmentId; readonly label: string }>;
}) {
  const navigate = useNavigate();
  // The hash brings the focus back to the row, which the new scope draws again.
  const show = (machine: EnvironmentId) =>
    void navigate({
      to: "/settings/labs",
      search: { project: undefined, machine, checkout: undefined },
      hash: props.targetId,
      hashScrollIntoView: false,
    });
  const [first, ...others] = props.machines;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span>{props.reason}</span>
      {others.length === 0 && first ? (
        <Button size="sm" variant="outline" onClick={() => show(first.id)}>
          <span className="max-w-48 truncate">Show for {first.label}</span>
        </Button>
      ) : (
        <Menu>
          <MenuTrigger render={<Button size="sm" variant="outline" />}>
            Show for
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {props.machines.map(({ id, label }) => (
              <MenuItem key={id} onClick={() => show(id)}>
                {label}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      )}
    </div>
  );
}

const GIT_STARTER_MODES = {
  off: "Off",
  on: "On",
  compare: "Compare",
} satisfies Record<GitStarterMode, string>;

function GitStarterRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["gitStarter"]);
  const row = useMachineRow(
    "git-starter",
    "gitStarter",
    "Linux",
    <Select
      value={mixed ? null : settings.gitStarter}
      onValueChange={(value) => {
        if (value !== null) updateSettings({ gitStarter: value });
      }}
    >
      <SelectTrigger size="sm" aria-label="Faster Git start">
        <SelectValue>{mixed ? "Mixed" : GIT_STARTER_MODES[settings.gitStarter]}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {GitStarterMode.literals.map((mode) => (
          <SelectItem key={mode} value={mode}>
            {GIT_STARTER_MODES[mode]}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>,
  );
  return row ? (
    <SettingsRow
      {...row}
      description="Lets a small helper start Git, to spare the app short pauses. Compare switches it on and off every hour and measures the gain."
    />
  ) : null;
}

function FastWorktreeCheckoutRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const row = useMachineRow(
    "worktree-fast-checkout",
    "fastWorktreeCheckout",
    "macOS",
    <ScopedSwitch
      settingKeys={["fastWorktreeCheckout"]}
      checked={settings.fastWorktreeCheckout}
      onCheckedChange={(checked) => updateSettings({ fastWorktreeCheckout: Boolean(checked) })}
      aria-label="Fast worktree checkout"
    />,
  );
  return row ? (
    <SettingsRow
      {...row}
      description="On a Mac, clone new worktrees from a checkout cached in the Weave home folder instead of writing every file. Uses Git’s normal checkout when it can’t. Turning it off deletes the cache."
    />
  ) : null;
}

function InitiativesRow() {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  return (
    <SettingsRow
      devicePreference
      {...searchableSetting("initiatives")}
      description="An arc is an outcome with any number of threads. Show its status, goals and threads."
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => void updateClientSettings({ initiativesEnabled: checked })}
          aria-label="Arcs"
        />
      }
    />
  );
}
