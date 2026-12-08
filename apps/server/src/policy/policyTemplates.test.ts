import { assert, it } from "@effect/vitest";
import {
  MACOS_MANAGED_PREFERENCES_PATH,
  RETIRED_WINDOWS_POLICY_VALUES,
  WINDOWS_POLICY_GROUPS,
  WINDOWS_POLICY_LISTS,
  WINDOWS_POLICY_VALUES,
} from "@weave/shared/managedPolicyFile";

import { macosProfile, windowsAdmx, windowsAdml } from "./policyTemplates.ts";

it("gives every registry value the Windows reader accepts a Group Policy control", () => {
  const admx = windowsAdmx();
  assert.include(admx, 'valueName="TailscaleServe"');
  assert.include(windowsAdml(), "Allow Tailscale Serve");
  for (const name of Object.keys(WINDOWS_POLICY_VALUES)) {
    if (RETIRED_WINDOWS_POLICY_VALUES.has(name)) {
      assert.notInclude(admx, `valueName="${name}"`);
    } else {
      assert.include(admx, `valueName="${name}"`);
    }
  }
  for (const key of Object.keys(WINDOWS_POLICY_LISTS)) {
    assert.include(admx, `key="SOFTWARE\\Policies\\Weave\\Weave\\${key}"`);
  }
  for (const name of Object.keys(WINDOWS_POLICY_GROUPS)) {
    assert.include(admx, `valueName="${name}"`);
  }
});

it("includes the Serve limit in a macOS profile", () => {
  const profile = macosProfile(
    { schemaVersion: 1, organization: "Example Corp", limits: { tailscaleServe: false } },
    { profile: "profile-uuid", payload: "payload-uuid" },
  );
  assert.equal(profile._tag, "Valid");
  if (profile._tag === "Valid")
    assert.match(profile.profile, /<key>tailscaleServe<\/key>\s*<false\s*\/>/);
});

it("writes a macOS profile for the domain the reader looks for", () => {
  const profile = macosProfile(
    { schemaVersion: 1, organization: "Example Corp" },
    { profile: "profile-uuid", payload: "payload-uuid" },
  );
  assert.equal(profile._tag, "Valid");
  const domain = MACOS_MANAGED_PREFERENCES_PATH.replace(/^.*\/(.*)\.plist$/, "$1");
  assert.equal(domain, "dev.wingstack.weavewing");
  if (profile._tag === "Valid") {
    assert.include(profile.profile, `<key>PayloadType</key>\n      <string>${domain}</string>`);
  }
});

it("refuses a profile for a policy with a null value, which a plist cannot hold", () => {
  const profile = macosProfile(
    {
      schemaVersion: 1,
      organization: "Example Corp",
      settings: { defaultModelSelection: { value: null, locked: true } },
    },
    { profile: "profile-uuid", payload: "payload-uuid" },
  );
  assert.deepStrictEqual(profile, {
    _tag: "Invalid",
    reason:
      "settings.defaultModelSelection is null, which a configuration profile cannot hold; deploy this policy as a file.",
  });
});
