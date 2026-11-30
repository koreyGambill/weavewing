import { describe, expect, it } from "vite-plus/test";

import { machineWarningLabel } from "./machineWarningLabel.logic";

describe("machine warning label", () => {
  it("keeps host names out of single-machine warnings", () => {
    const warnings = [{ label: "Long workstation name", reasons: ["Low disk space"] }];
    expect(machineWarningLabel(warnings)).toBe("Low disk space");
  });

  it("counts machines by problem across overlapping warnings", () => {
    expect(
      machineWarningLabel([
        { reasons: ["Low disk space"] },
        { reasons: ["Low disk space", "CPU overloaded"] },
        { reasons: ["Low memory"] },
      ]),
    ).toBe("Low disk on 2 machines, CPU overloaded, Low memory");
  });
});
