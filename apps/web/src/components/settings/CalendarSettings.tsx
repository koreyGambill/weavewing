import { minuteTickMs } from "@weave/client-runtime/clock";
import { useAtomValue } from "@effect/atom-react";
import type { CalendarSubscription, EnvironmentId, SecretReference } from "@weave/contracts";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import { APP_BASE_NAME } from "~/branding";
import { cn } from "~/lib/utils";
import { useNowMinute } from "../../hooks/useNowMinute";
import { persistClientSettingsPatch, useClientSettings } from "../../hooks/useSettings";
import {
  calendarDelete,
  calendarRefresh,
  calendarSubscriptions,
  calendarUpsert,
} from "../../state/calendar";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import {
  CALENDAR_COLORS,
  nextCalendarColor,
  subscriptionStatusLabel,
} from "../calendar/calendar.logic";
import { announcesInMenuBar } from "../calendar/NextEvent";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { RefreshIcon } from "../ui/refresh-icon";
import { Switch } from "../ui/switch";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { searchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

export function CalendarSettings({
  adding,
  onAddingChange,
}: {
  adding: boolean;
  onAddingChange: (adding: boolean) => void;
}) {
  const { scope, environment } = useSettingsScope();
  if (scope.kind !== "environment" || !environment) {
    return (
      <SettingsScopeNotice target="environment">
        Choose one environment to manage its calendar subscriptions.
      </SettingsScopeNotice>
    );
  }
  if (
    environment.connection.phase !== "connected" ||
    environment.serverConfig?.environment.capabilities.calendarSubscriptions !== true
  ) {
    return (
      <SettingsPageContainer>
        <SettingsSection title="Calendar">
          <p className="px-4 py-3 text-sm text-muted-foreground">
            Connect to an environment running a version of {APP_BASE_NAME} that supports calendar
            subscriptions.
          </p>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <EnvironmentCalendarSettings
      key={environment.environmentId}
      environmentId={environment.environmentId}
      label={environment.label}
      adding={adding}
      onAddingChange={onAddingChange}
    />
  );
}

function EnvironmentCalendarSettings({
  environmentId,
  label,
  adding,
  onAddingChange,
}: {
  environmentId: EnvironmentId;
  label: string;
  adding: boolean;
  onAddingChange: (adding: boolean) => void;
}) {
  const query = useEnvironmentQuery(calendarSubscriptions({ environmentId, input: {} }));
  const canEdit = useAtomValue(calendarUpsert.permissionAtom(environmentId));
  const [editing, setEditing] = useState<CalendarSubscription | null>(null);
  const subscriptions = query.data ?? [];
  return (
    <SettingsPageContainer>
      <SettingsSection
        id="calendar-subscriptions"
        title="Calendar subscriptions"
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={!canEdit}
            onClick={() => onAddingChange(true)}
          >
            <PlusIcon />
            Add calendar
          </Button>
        }
      >
        <p className="px-4 py-3 text-xs text-muted-foreground">
          Read-only calendars from iCal (.ics) links, fetched by {label} about every 10 minutes and
          shown in the Calendar view. Agents on {label} can read them with the calendar_agenda tool.
          A private link works like a password, so {APP_BASE_NAME} stores it on the server and shows
          only its host.
        </p>
        {!canEdit && (
          <p className="px-4 pb-3 text-xs text-muted-foreground">
            The settings permission is required to manage calendars.
          </p>
        )}
        {query.error && (
          <p role="alert" className="px-4 py-3 text-sm text-destructive">
            {query.error}
          </p>
        )}
        {query.isPending && query.data === null && (
          <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
            Loading calendars…
          </p>
        )}
        {query.data?.length === 0 && (
          <SettingsRow
            title="No calendars"
            description="Add a Google, Outlook, iCloud, or other calendar by its iCal link."
          />
        )}
        {query.data?.map((subscription) => (
          <CalendarSubscriptionRow
            key={subscription.id}
            subscription={subscription}
            environmentId={environmentId}
            canEdit={canEdit}
            onEdit={() => setEditing(subscription)}
          />
        ))}
      </SettingsSection>
      {subscriptions.length > 0 && <AnnouncementSettings environmentId={environmentId} />}
      <SettingsSection title="Finding a calendar's iCal link">
        <CalendarLinkHelp />
      </SettingsSection>
      {(adding || editing !== null) && (
        <CalendarSubscriptionEditor
          environmentId={environmentId}
          subscription={editing ?? undefined}
          defaultColor={nextCalendarColor(subscriptions)}
          onClose={() => {
            setEditing(null);
            if (adding) onAddingChange(false);
          }}
        />
      )}
    </SettingsPageContainer>
  );
}

function AnnouncementSettings({ environmentId }: { environmentId: EnvironmentId }) {
  const primary = usePrimaryEnvironmentId() === environmentId;
  const showNextEvent = useClientSettings((settings) => settings.showNextEvent);
  const remind = useClientSettings((settings) => settings.remindMeetingStart);
  const silenced = useClientSettings((settings) => settings.silencedMeetings.length);
  if (!primary) return null;
  return (
    <SettingsSection title="On this device">
      <SettingsRow
        {...searchableSetting("show-next-event")}
        description={`From an hour before, says what comes next and when ${
          announcesInMenuBar() ? "in the menu bar" : "at the end of the title bar"
        }. An event its calendar marks as private shows as “Private event”.`}
        control={
          <Switch
            checked={showNextEvent}
            onCheckedChange={(checked) =>
              void persistClientSettingsPatch({ showNextEvent: checked })
            }
            aria-label="Show the next event"
          />
        }
      />
      {window.desktopBridge?.setNextEvents && (
        <SettingsRow
          {...searchableSetting("remind-meeting-start")}
          description={`A large card above all windows, with a sound, when an event with a meeting link starts. ${APP_BASE_NAME} can't tell if you declined, or joined without pressing Join here.`}
          status={
            silenced > 0 && (
              <span className="flex items-center gap-1">
                {silenced} {silenced === 1 ? "event" : "events"} silenced
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => void persistClientSettingsPatch({ silencedMeetings: [] })}
                >
                  Remind me of all again
                </Button>
              </span>
            )
          }
          control={
            <Switch
              checked={remind}
              onCheckedChange={(checked) =>
                void persistClientSettingsPatch({ remindMeetingStart: checked })
              }
              aria-label="Remind me loudly when a meeting starts"
            />
          }
        />
      )}
    </SettingsSection>
  );
}

function CalendarLinkHelp() {
  return (
    <div className="space-y-3 px-4 py-3 text-xs text-muted-foreground">
      <p>
        <span className="font-medium text-foreground">Google Calendar:</span> on the web, open
        Settings, choose the calendar under “Settings for my calendars”, then Integrate calendar.
        Copy “Secret address in iCal format”. Anyone with this link can read the calendar; reset it
        there if it leaks.
      </p>
      <p>
        <span className="font-medium text-foreground">Outlook:</span> Settings → Calendar → Shared
        calendars → Publish a calendar. Choose a calendar and “Can view all details”, publish, and
        copy the ICS link.
      </p>
      <p>
        <span className="font-medium text-foreground">iCloud:</span> in Calendar, share the calendar
        as a Public Calendar and copy its webcal:// link.
      </p>
      <p>
        Links that start with webcal:// work as they are. To keep the link in 1Password instead,
        pick your secret provider next to the link field and enter its reference.
      </p>
    </div>
  );
}

function CalendarSubscriptionRow({
  subscription,
  environmentId,
  canEdit,
  onEdit,
}: {
  subscription: CalendarSubscription;
  environmentId: EnvironmentId;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const remove = useAtomCommand(calendarDelete, { reportFailure: true });
  const refresh = useAtomCommand(calendarRefresh, { reportFailure: true });
  const canRefresh = useAtomValue(calendarRefresh.permissionAtom(environmentId));
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState(false);
  const now = useNowMinute();
  const status = subscriptionStatusLabel(subscription.status, (iso) =>
    formatRelativeTimeLabel(iso, minuteTickMs(now)),
  );
  const source =
    subscription.source._tag === "Link"
      ? subscription.source.masked
      : `${subscription.source.reference.reference} (${subscription.source.reference.provider})`;
  return (
    <>
      <SettingsRow
        title={
          <span className="flex items-center gap-2">
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: subscription.color }}
            />
            {subscription.name}
          </span>
        }
        description={
          <span>
            <span className="block break-all">{source}</span>
            <span
              className={cn("block", status.tone === "error" && "text-destructive")}
              role={status.tone === "error" ? "alert" : undefined}
            >
              {status.text}
            </span>
          </span>
        }
        control={
          <div className="flex flex-wrap items-center justify-end gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={!canRefresh || pending || subscription.status.refreshing}
              onClick={async () => {
                setPending(true);
                await refresh({ environmentId, input: { id: subscription.id } });
                setPending(false);
              }}
            >
              <RefreshIcon refreshing={pending || subscription.status.refreshing} />
              Refresh
            </Button>
            <Button size="xs" variant="ghost" disabled={!canEdit} onClick={onEdit}>
              Edit
            </Button>
            <Button
              size="xs"
              variant="ghost-destructive"
              disabled={!canEdit}
              onClick={() => setRemoving(true)}
            >
              Remove
            </Button>
          </div>
        }
      />
      {removing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setRemoving(false);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>Remove {subscription.name}?</DialogTitle>
              <DialogDescription>
                Its events leave the Calendar view and the saved link is deleted from this server.
                The calendar itself is not changed.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRemoving(false)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={pending}
                onClick={async () => {
                  setPending(true);
                  const result = await remove({ environmentId, input: { id: subscription.id } });
                  setPending(false);
                  if (result._tag === "Success") setRemoving(false);
                }}
              >
                Remove calendar
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}

function CalendarSubscriptionEditor({
  environmentId,
  subscription,
  defaultColor,
  onClose,
}: {
  environmentId: EnvironmentId;
  subscription: CalendarSubscription | undefined;
  defaultColor: string;
  onClose: () => void;
}) {
  const save = useAtomCommand(calendarUpsert, { reportFailure: true });
  const canEdit = useAtomValue(calendarUpsert.permissionAtom(environmentId));
  const secretSources = useSecretSources(environmentId);
  const [name, setName] = useState(subscription?.name ?? "");
  const [color, setColor] = useState(subscription?.color ?? defaultColor);
  const [link, setLink] = useState<string | SecretReference>(
    subscription?.source._tag === "Reference" ? subscription.source.reference : "",
  );
  const [linkValid, setLinkValid] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const linkValue = typeof link === "string" ? link.trim() : link;
  const savedReference =
    subscription?.source._tag === "Reference" ? subscription.source.reference : undefined;
  const linkChanged =
    typeof linkValue === "string"
      ? linkValue !== ""
      : linkValue.provider !== savedReference?.provider ||
        linkValue.reference !== savedReference?.reference;

  const submit = async () => {
    if (!name.trim()) {
      setError("Enter a name.");
      return;
    }
    if (!subscription && linkValue === "") {
      setError("Enter the calendar's iCal link.");
      return;
    }
    if (!linkValid) {
      setError("Enter a valid secret reference.");
      return;
    }
    setError(null);
    setPending(true);
    const result = await save({
      environmentId,
      input: {
        ...(subscription ? { id: subscription.id } : {}),
        name: name.trim(),
        color,
        ...(linkChanged ? { url: linkValue } : {}),
      },
    });
    setPending(false);
    if (result._tag === "Success") onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{subscription ? "Edit calendar" : "Add calendar"}</DialogTitle>
          <DialogDescription>
            The server fetches the link, so it must be reachable from that machine. Calendars are
            read-only here.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="calendar-subscription-form"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!pending && canEdit) void submit();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="calendar-subscription-name">Name</Label>
              <Input
                id="calendar-subscription-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Work"
                required
                autoFocus
                disabled={!canEdit}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="calendar-subscription-link">iCal link</Label>
              <SecretSourceInput
                id="calendar-subscription-link"
                aria-label="Calendar link"
                value={link}
                sources={secretSources}
                environmentId={environmentId}
                placeholder={
                  subscription?.source._tag === "Link"
                    ? "Leave blank to keep the saved link"
                    : "https://calendar.google.com/calendar/ical/…/basic.ics"
                }
                disabled={!canEdit}
                onChange={(event) => setLink(event.target.value)}
                onSecretChange={(secret) => setLink(secret ?? "")}
                onValidityChange={setLinkValid}
              />
              {subscription?.source._tag === "Link" && (
                <p className="break-all text-xs text-muted-foreground">
                  Saved: {subscription.source.masked}
                </p>
              )}
            </div>
            <fieldset className="grid gap-1.5">
              <legend className="mb-1.5 text-sm font-medium">Color</legend>
              <div className="flex flex-wrap gap-2">
                {CALENDAR_COLORS.map((swatch) => (
                  <button
                    key={swatch.value}
                    type="button"
                    aria-label={swatch.name}
                    aria-pressed={color === swatch.value}
                    disabled={!canEdit}
                    onClick={() => setColor(swatch.value)}
                    className={cn(
                      "size-6 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                      color === swatch.value && "ring-2 ring-foreground ring-inset",
                    )}
                    style={{ backgroundColor: swatch.value }}
                  />
                ))}
              </div>
            </fieldset>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            form="calendar-subscription-form"
            type="submit"
            disabled={pending || !canEdit || !linkValid}
          >
            {pending ? "Saving…" : subscription ? "Save changes" : "Add calendar"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
