import { useAtomValue } from "@effect/atom-react";
import {
  createSettingsNoticesAtom,
  type SettingsNotice,
} from "@weave/client-runtime/state/settings-problems";
import { AuthSettingsWriteScope } from "@weave/contracts";
import { memo, useState } from "react";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { Sheet } from "../../components/ui/Sheet";
import { useLargeText } from "../../components/ui/useLargeText";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

const settingsNoticesAtom = createSettingsNoticesAtom({
  presentations: (get) => get(environmentPresentations.presentationsAtom),
  profiles: () => [],
  extend: () => ({}),
});

const keyOf = ({ environmentId, path }: SettingsNotice) => `${environmentId} ${path}`;

/** A row for each settings file that can't be read, until it can be. */
export const SettingsProblemEntry = memo(function SettingsProblemEntry() {
  const notices = useAtomValue(settingsNoticesAtom);
  const largeText = useLargeText();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = notices.find((notice) => keyOf(notice) === openKey);
  return (
    <>
      {notices.map((notice) => (
        <Pressable
          key={keyOf(notice)}
          accessibilityRole="button"
          accessibilityLabel={notice.title}
          accessibilityHint="Shows the file and what applies until then"
          onPress={() => setOpenKey(keyOf(notice))}
          className="mx-4 mb-2 min-h-11 flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 active:bg-subtle"
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={15}
            tintColorClassName="accent-warning-foreground"
          />
          <AppText className="min-w-0 flex-1 font-weave-medium text-sm">{notice.title}</AppText>
          {largeText ? null : (
            <SymbolView
              name="chevron.right"
              size={11}
              tintColorClassName="accent-foreground-muted"
            />
          )}
        </Pressable>
      ))}
      {open ? (
        <Sheet title="Settings file" open onClose={() => setOpenKey(null)}>
          <SettingsProblemDetail key={openKey} notice={open} />
        </Sheet>
      ) : null}
    </>
  );
});

function SettingsProblemDetail({ notice }: { readonly notice: SettingsNotice }) {
  const canCheck = useEnvironmentScope(notice.environmentId, AuthSettingsWriteScope);
  const reread = useAtomCommand(serverEnvironment.rereadSettings);
  const [check, setCheck] = useState<"idle" | "running" | "unreadable" | "failed">("idle");
  return (
    <FitSheet header={null} contentContainerClassName="gap-3 px-5 pt-2">
      <AppText accessibilityRole="header" className="font-weave-bold text-sm">
        {notice.title}
      </AppText>
      <AppText className="text-sm">{notice.description}</AppText>
      <AppText selectable className="rounded-xl bg-subtle px-3 py-2 font-mono text-xs">
        {notice.path}
      </AppText>
      {check === "unreadable" || check === "failed" ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="text-sm text-warning-foreground"
        >
          {check === "unreadable" ? "It still can't be read." : "The check failed. Try again."}
        </AppText>
      ) : null}
      {canCheck ? (
        <Button
          fullWidth
          label="Check again"
          loading={check === "running"}
          onPress={async () => {
            setCheck("running");
            const result = await reread({ environmentId: notice.environmentId, input: {} });
            // Repaired, the settings that arrive close this sheet.
            setCheck(result._tag === "Success" ? "unreadable" : "failed");
          }}
        />
      ) : null}
    </FitSheet>
  );
}
