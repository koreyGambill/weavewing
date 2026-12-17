const { execFileSync } = require("node:child_process");
const path = require("node:path");

const { withDangerousMod } = require("expo/config-plugins");

const BUILD_SCRIPT = path.resolve(__dirname, "../../../scripts/build-tailcat-ios.ts");

// The weave-tailcat module links tailcat's Go library, built from its pinned source here, before
// CocoaPods reads the module's podspec. The build is cached, so a repeated prebuild only copies it.
module.exports = function withIosTailcat(config) {
  return withDangerousMod(config, [
    "ios",
    (nextConfig) => {
      execFileSync(process.execPath, [BUILD_SCRIPT], { stdio: "inherit" });
      return nextConfig;
    },
  ]);
};
