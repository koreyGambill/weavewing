// @ts-check
const fs = require("node:fs");
const path = require("node:path");

// Include the major version, which Expo ignores, to prevent OTAs reaching older store binaries.
const appConfig = fs.readFileSync(path.join(__dirname, "app.config.ts"), "utf8");
const version =
  process.env.WEAVE_MOBILE_VERSION ??
  appConfig.match(/^ {2}version: repoEnv\.WEAVE_MOBILE_VERSION \?\? "([^"]+)"/m)?.[1];
const majorVersion = version?.match(/^(\d+)\./)?.[1];
if (!majorVersion) {
  throw new Error("fingerprint.config.js could not read the app version from app.config.ts");
}

// Prebuild builds the weave-tailcat module's Vendor directory from the pinned tailcat, so the pin
// stands in for it: an unbuilt checkout and a built one get the same fingerprint.
const tailcatLib = fs.readFileSync(path.join(__dirname, "../../scripts/lib/tailcat.ts"), "utf8");
const tailcatPin = [
  "TAILCAT_VERSION",
  "TAILCAT_MODULE_SUM",
  "TAILCAT_GO_TOOLCHAIN",
  "TAILCAT_IOS_PACKAGING",
].map((name) => tailcatLib.match(new RegExp(`^(?:export )?const ${name} = "([^"]+)";$`, "m"))?.[1]);
if (tailcatPin.some((value) => value === undefined)) {
  throw new Error(
    "fingerprint.config.js could not read the tailcat pin from scripts/lib/tailcat.ts",
  );
}

module.exports = {
  nativeModuleSourceType: "files",
  ignorePaths: ["modules/weave-tailcat/Vendor/**/*"],
  extraSources: [
    { type: "contents", id: "appMajorVersion", contents: majorVersion },
    { type: "contents", id: "tailcatPin", contents: tailcatPin.join(" ") },
  ],
};
