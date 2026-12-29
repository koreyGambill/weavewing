import { Link } from "@tanstack/react-router";
import { GitStarterMode } from "@weave/contracts";

import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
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

/** Whether the scope is machines, and each of them honors the setting. */
function useMachinesOffer(capability: "fastWorktreeCheckout" | "gitStarter") {
  const { scope, connectedEnvironments } = useSettingsScope();
  return (
    scope.kind !== "project" &&
    scope.kind !== "checkout" &&
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (environment) => environment.serverConfig?.environment.capabilities[capability] === true,
    )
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
  if (!useMachinesOffer("gitStarter")) return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("git-starter")}
      settingKeys={["gitStarter"]}
      description="Lets a small helper start Git, to spare the app short pauses. Compare switches it on and off every hour and measures the gain."
      control={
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
        </Select>
      }
    />
  );
}

/** Only macOS servers honor it. */
function FastWorktreeCheckoutRow() {
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  if (!useMachinesOffer("fastWorktreeCheckout")) return null;
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("worktree-fast-checkout")}
      settingKeys={["fastWorktreeCheckout"]}
      description="On a Mac, clone new worktrees from a checkout cached in the Weave home folder instead of writing every file. Uses Git’s normal checkout when it can’t. Turning it off deletes the cache."
      control={
        <ScopedSwitch
          settingKeys={["fastWorktreeCheckout"]}
          checked={settings.fastWorktreeCheckout}
          onCheckedChange={(checked) => updateSettings({ fastWorktreeCheckout: Boolean(checked) })}
          aria-label="Fast worktree checkout"
        />
      }
    />
  );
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
