import { Plus, X } from "lucide-react";
import { useId } from "react";

import { randomUUID } from "../../lib/utils";

import { terminalThemePattern, useTerminalThemeRules } from "../../terminalThemeRules";
import type { ThemeDefinition } from "../../themePalette";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsSection } from "./settingsLayout";

export function TerminalThemeRules({ themes }: { themes: readonly ThemeDefinition[] }) {
  const [rules, setRules] = useTerminalThemeRules();
  const fieldId = useId();
  const options = [
    { value: "", label: "Keep tile theme" },
    ...themes.map((theme) => ({
      value: theme.id,
      label: theme.label,
    })),
  ];

  return (
    <SettingsSection id="terminal-theme-rules" title="Terminal theme rules">
      <p className="text-sm text-muted-foreground">
        The first regex that matches a command submitted in a terminal colors that tile until you
        change its theme or another rule matches. Command text is never saved.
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
            <Select
              items={options}
              value={rule.themeId}
              onValueChange={(value) => update({ themeId: value ?? "" })}
            >
              <SelectTrigger aria-label={`Rule ${index + 1} theme`}>
                <SelectValue>
                  {options.find((option) => option.value === rule.themeId)?.label ??
                    "Keep tile theme"}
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
            <div className="w-10 shrink-0">
              <Input
                aria-label={`Rule ${index + 1} accent`}
                type="color"
                nativeInput
                size="compact"
                value={rule.accent}
                onChange={(event) => update({ accent: event.currentTarget.value })}
              />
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
            { id: randomUUID(), pattern: "", themeId: "", accent: "#e24b4b" },
          ])
        }
      >
        <Plus /> Add rule
      </Button>
    </SettingsSection>
  );
}
