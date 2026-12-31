import { type EnvironmentId, PROFILE_NAME_MAX_LENGTH, type ProfileLook } from "@weave/contracts";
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
import { channelDispatch, channelsAtom } from "../state/channels";
import { useAtomCommand } from "../state/use-atom-command";
import { LookPicker } from "./LookPicker";
import { freeLook, useProfilesUpdate } from "./profileCommands";
import { useProfiles } from "./profiles";
import { switchProfile } from "./switchProfile";

const WORK: ProfileLook = { name: "Work", symbol: "briefcase", color: "indigo" };
const PERSONAL: ProfileLook = { name: "Personal", symbol: "home", color: "emerald" };

/**
 * Makes a profile and opens it. The second one also gives the first its name, which until then
 * needed none.
 */
export function CreateProfileDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
}) {
  const { environmentId } = props;
  const { profiles } = useProfiles();
  const isSecond = profiles.length === 0;
  const [first, setFirst] = useState(WORK);
  const [profile, setProfile] = useState<ProfileLook>(() =>
    isSecond ? PERSONAL : { name: "", ...freeLook(profiles) },
  );
  const [shares, setShares] = useState(false);
  const { update, problem, isPending } = useProfilesUpdate(environmentId);
  const dispatchChannel = useAtomCommand(channelDispatch, { reportFailure: true });
  const canShare = useAtomValue(channelDispatch.permissionAtom(environmentId));
  const progress = useAtomValue(channelsAtom).find(
    (entry) => entry.environmentId === environmentId && entry.channel.slug === "progress",
  )?.channel;
  const shareId = useId();
  const name = profile.name.trim();
  const isReady = name !== "" && (!isSecond || first.name.trim() !== "");

  const create = async () => {
    const list = await update({
      _tag: "create",
      ...(isSecond ? { first } : {}),
      profile,
    });
    const made = list?.at(-1);
    if (list === null || made === undefined) return;
    props.onClose();
    switchProfile(made);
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
        belongsTo: { kind: "profiles", ids: [...sharers, made.id] },
      },
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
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
