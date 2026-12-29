import { beforeEach, expect, it, vi } from "vite-plus/test";

const dialog = vi.hoisted(() => ({ alert: vi.fn(), confirm: vi.fn() }));
vi.mock("../../components/ui/Dialog", () => dialog);

import { snoozeFromMenu } from "./snoozeFromMenu";

const now = new Date("2026-12-27T14:05:00.000Z");
const preset = (id: string, snoozedUntil: string) => ({ id, label: id, time: "", snoozedUntil });
const choose = (event: string, snoozedUntil: string) => {
  const onSnooze = vi.fn();
  const displayedPresets = [preset("morning", snoozedUntil)] as never;
  snoozeFromMenu({ event, displayedPresets, now, presets: [], onSnooze });
  return onSnooze;
};

beforeEach(() => {
  dialog.alert.mockClear();
  dialog.confirm.mockClear();
});

it("snoozes a chat at once when a time is chosen, without asking", () => {
  const until = "2026-12-28T09:00:00.000Z";
  expect(choose("snooze:morning", until)).toHaveBeenCalledExactlyOnceWith(until);
  expect(dialog.confirm).not.toHaveBeenCalled();
  expect(dialog.alert).not.toHaveBeenCalled();
});

it("says so when the time has passed while the menu was open, and leaves other actions alone", () => {
  expect(choose("snooze:morning", "2026-12-27T14:00:00.000Z")).not.toHaveBeenCalled();
  expect(dialog.alert).toHaveBeenCalledOnce();
  expect(choose("archive", "2026-12-28T09:00:00.000Z")).not.toHaveBeenCalled();
  expect(dialog.alert).toHaveBeenCalledOnce();
});
