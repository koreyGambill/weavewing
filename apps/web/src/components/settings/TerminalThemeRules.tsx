import { Plus, X } from "lucide-react";
import { useId } from "react";

import { randomUUID } from "../../lib/utils";

import { terminalThemePattern, useTerminalThemeRules } from "../../terminalThemeRules";
import type { ThemeDefinition } from "../../themePalette";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ITEM_ROW_CLASSNAME } from "./itemRows";
import { SettingsSection } from "./settingsLayout";

export function TerminalThemeRules({ themes }: { themes: readonly ThemeDefinition[] }) {
  const [rules, setRules] = useTerminalThemeRules();
  const fieldId = useId();
  const defaultThemeId = themes.find((theme) => theme.id === "dracula")?.id ?? themes[0]?.id ?? "";
  const options = themes.map((theme) => ({
    value: theme.id,
    label: theme.label,
  }));

  return (
    <SettingsSection id="terminal-theme-rules" title="Terminal theme rules">
      <div className={ITEM_ROW_CLASSNAME}>
        <p className="mb-2 text-sm text-muted-foreground">
          The first regex that matches a command submitted in a terminal switches that tab’s theme
          until you change it or another rule matches. Command text is never saved.
        </p>
        {rules.map((rule, index) => {
          const error = rule.pattern !== "" && !terminalThemePattern(rule.pattern);
          const errorId = `${fieldId}-${rule.id}`;
          const update = (changes: Partial<typeof rule>) =>
            setRules((current) =>
              current.map((entry) => (entry.id === rule.id ? { ...entry, ...changes } : entry)),
            );
          return (
            <div key={rule.id} className="flex flex-wrap items-start gap-2 py-1">
              <div className="min-w-44 flex-1">
                <Input
                  aria-label={`Command regex ${index + 1}`}
                  aria-invalid={error || undefined}
                  aria-describedby={error ? errorId : undefined}
                  nativeInput
                  size="compact"
                  placeholder={String.raw`^ssh\s+.*production`}
                  value={rule.pattern}
                  onChange={(event) => update({ pattern: event.currentTarget.value })}
                />
                {error && (
                  <p id={errorId} className="text-xs text-destructive">
                    Invalid regular expression
                  </p>
                )}
              </div>
              <div className="w-44">
                <Select
                  items={options}
                  value={rule.themeId}
                  onValueChange={(value) => update({ themeId: value ?? "" })}
                >
                  <SelectTrigger aria-label={`Rule ${index + 1} theme`}>
                    <SelectValue>
                      {options.find((option) => option.value === rule.themeId)?.label ??
                        "Choose theme"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {options.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <Button
                aria-label={`Remove rule ${index + 1}`}
                size="icon-sm"
                variant="ghost"
                onClick={() => setRules((current) => current.filter(({ id }) => id !== rule.id))}
              >
                <X />
              </Button>
            </div>
          );
        })}
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            setRules((current) => [
              ...current,
              { id: randomUUID(), pattern: "", themeId: defaultThemeId, accent: "" },
            ])
          }
        >
          <Plus /> Add rule
        </Button>
      </div>
    </SettingsSection>
  );
}
