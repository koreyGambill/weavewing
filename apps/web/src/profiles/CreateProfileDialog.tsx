import {
  type EnvironmentId,
  type Profile,
  PROFILE_NAME_MAX_LENGTH,
  type ProfileLook,
  type ProviderInstanceId,
  type ServerSettings,
} from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useId, useState } from "react";

import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Radio, RadioGroup } from "../components/ui/radio-group";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { channelDispatch, channelsAtom } from "../state/channels";
import { useAtomCommand } from "../state/use-atom-command";
import { AccountChoice, useAccounts } from "./AccountChoice";
import { LookPicker } from "./LookPicker";
import { freeLook, useProfilesUpdate } from "./profileCommands";
import { ProfileTile } from "./profileLook";
import { useProfiles } from "./profiles";
import { switchProfile } from "./switchProfile";

const WORK: ProfileLook = { name: "Work", symbol: "briefcase", color: "indigo" };
const PERSONAL: ProfileLook = { name: "Personal", symbol: "home", color: "emerald" };

/** What agents may do with Weavewing's defaults, and what of it the open profile doesn't allow. */
function freshAccess(open: ServerSettings, openName: string) {
  return [
    "Agents work without asking: they run commands and change files. They can't control devices.",
    ...(open.defaultRuntimeMode === "full-access" ? [] : [`That's more than in ${openName}.`]),
    ...(open.enableAgentBrowserAccess
      ? []
      : [`They can also use the browser, which is off in ${openName}.`]),
  ].join(" ");
}

/**
 * Makes a profile, says once what it shares with the others, and opens it. The second one also gives
 * the first its name, which until then needed none.
 */
export function CreateProfileDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const { environmentId } = props;
  const { profiles, open } = useProfiles();
  const openSettings = useEnvironmentSettings(environmentId);
  const isSecond = profiles.length === 0;
  const [first, setFirst] = useState(WORK);
  const [profile, setProfile] = useState<ProfileLook>(() =>
    isSecond ? PERSONAL : { name: "", ...freeLook(profiles) },
  );
  const [settings, setSettings] = useState<"fresh" | "copy">("fresh");
  /** The user's own marks; null while they are those the choice above brings. */
  const [marked, setMarked] = useState<ReadonlyArray<ProviderInstanceId> | null>(null);
  const { accounts, withheldByFirst } = useAccounts(environmentId);
  const withheld = marked ?? (settings === "copy" ? withheldByFirst : []);
  const hasAccount =
    accounts.length < 2 || accounts.some(({ instanceId }) => !withheld.includes(instanceId));
  const [shares, setShares] = useState(false);
  const [made, setMade] = useState<Profile | null>(null);
  const { update, problem, isPending } = useProfilesUpdate(environmentId);
  const dispatchChannel = useAtomCommand(channelDispatch, { reportFailure: true });
  const canShare = useAtomValue(channelDispatch.permissionAtom(environmentId));
  const progress = useAtomValue(channelsAtom).find(
    (entry) => entry.environmentId === environmentId && entry.channel.slug === "progress",
  )?.channel;
  const shareId = useId();
  const settingsId = useId();
  const nameOfFirst = isSecond
    ? first.name.trim() || WORK.name
    : (profiles.find((entry) => entry.first)?.name ?? WORK.name);
  const starts = [
    {
      value: "fresh",
      label: "Start fresh",
      help: freshAccess(openSettings, open?.name ?? nameOfFirst),
    },
    {
      value: "copy",
      label: `Copy all settings from ${nameOfFirst}`,
      help: "Everything except permission to edit files outside your projects.",
    },
  ] as const;
  const name = profile.name.trim();
  const isReady = name !== "" && (!isSecond || first.name.trim() !== "") && hasAccount;

  const create = async () => {
    const list = await update({
      _tag: "create",
      ...(isSecond ? { first } : {}),
      profile,
      settings,
      ...(accounts.length < 2 ? {} : { withheldProviderInstances: withheld }),
    });
    const added = list?.at(-1);
    if (list === null || added === undefined) return;
    setMade(added);
    // The profile is there either way, so a share that fails only says so.
    if (!shares || !progress || progress.belongsTo?.kind === "all") return;
    // A channel nobody shared yet belongs to the first profile, without saying so.
    const sharers =
      progress.belongsTo?.ids ?? list.filter((entry) => entry.first).map(({ id }) => id);
    await dispatchChannel({
      environmentId,
      input: {
        type: "channel.set-profiles",
        channelId: progress.id,
        belongsTo: { kind: "profiles", ids: [...sharers, added.id] },
      },
    });
  };

  const close = () => {
    props.onClose();
    if (made !== null) switchProfile(made);
  };

  if (made !== null)
    return (
      <Dialog open onOpenChange={(open) => !open && close()}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2.5">
                <ProfileTile profile={made} filled />
                {made.name} is ready
              </span>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-3 sm:grid-cols-2">
              <Listed
                title="Starts empty"
                items={["Threads and arcs", "Automations", "Notes page"]}
              />
              <Listed
                title="Shared by all profiles"
                items={[
                  "Projects and their files",
                  "Calendar and terminals",
                  "The browser and its sign-ins",
                  ...(shares && progress ? [`The channel ${progress.name}`] : []),
                ]}
              />
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button autoFocus onClick={close}>
              Open {made.name}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    );

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogPopup className="max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (isReady && !isPending) void create();
          }}
        >
          <DialogHeader>
            <DialogTitle>Create a profile</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-4">
              {isSecond ? (
                <NamedLook
                  label="Everything you have so far"
                  hint="All your threads stay here. Nothing moves."
                  look={first}
                  onChange={setFirst}
                />
              ) : null}
              <NamedLook
                label={isSecond ? "The new profile" : "Name"}
                hint="Click a symbol to change it and its color."
                look={profile}
                isInvalid={problem !== null}
                autoFocus
                onChange={setProfile}
              />
              <div className="grid gap-1.5">
                <p id={settingsId} className="text-xs font-medium text-muted-foreground">
                  Settings
                </p>
                <RadioGroup
                  aria-labelledby={settingsId}
                  density="compact"
                  value={settings}
                  onValueChange={(next) => {
                    setSettings(next);
                    setMarked(null);
                  }}
                >
                  {starts.map(({ value, label, help }) => (
                    <div key={value} className="flex gap-2.5 py-1.5">
                      <span className="flex pt-0.5">
                        <Radio
                          id={`${settingsId}-${value}`}
                          value={value}
                          aria-describedby={`${settingsId}-${value}-help`}
                        />
                      </span>
                      <div>
                        <label
                          htmlFor={`${settingsId}-${value}`}
                          className="block text-sm font-medium"
                        >
                          {label}
                        </label>
                        <p
                          id={`${settingsId}-${value}-help`}
                          className="text-xs text-muted-foreground"
                        >
                          {help}
                        </p>
                      </div>
                    </div>
                  ))}
                </RadioGroup>
              </div>
              {accounts.length < 2 ? null : (
                <AccountChoice accounts={accounts} withheld={withheld} onChange={setMarked} />
              )}
              {progress && canShare ? (
                <div className="flex gap-2.5">
                  <Checkbox
                    id={shareId}
                    checked={shares}
                    onCheckedChange={setShares}
                    aria-describedby={`${shareId}-hint`}
                  />
                  <div>
                    <label htmlFor={shareId} className="text-sm font-medium">
                      Share the channel {progress.name}
                    </label>
                    <p id={`${shareId}-hint`} className="text-xs text-muted-foreground">
                      Its agents can then read what others post there, and post themselves. You can
                      change this per channel later.
                    </p>
                  </div>
                </div>
              ) : null}
              {problem === null ? null : (
                <p role="alert" className="text-xs text-destructive">
                  {problem}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
            <Button type="submit" disabled={!isReady || isPending}>
              {name === "" ? "Create" : `Create ${name}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function Listed(props: { readonly title: string; readonly items: ReadonlyArray<string> }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-lg border border-border/60 px-4 py-3">
      <h3 id={id} className="mb-1.5 text-sm font-medium">
        {props.title}
      </h3>
      <ul className="grid gap-1 text-sm text-muted-foreground">
        {props.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

function NamedLook(props: {
  readonly label: string;
  readonly hint: string;
  readonly look: ProfileLook;
  readonly isInvalid?: boolean;
  readonly autoFocus?: boolean;
  readonly onChange: (look: ProfileLook) => void;
}) {
  const { look, onChange } = props;
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {props.label}
      </label>
      <div className="flex items-center gap-2.5">
        <LookPicker
          of={look.name.trim() || "the new profile"}
          look={look}
          onChange={(change) => onChange({ ...look, ...change })}
        />
        <Input
          id={id}
          autoFocus={props.autoFocus}
          aria-invalid={props.isInvalid}
          maxLength={PROFILE_NAME_MAX_LENGTH}
          value={look.name}
          onFocus={(event) => event.target.select()}
          onChange={(event) => onChange({ ...look, name: event.target.value })}
        />
      </div>
      <p className="text-xs text-muted-foreground">{props.hint}</p>
    </div>
  );
}
