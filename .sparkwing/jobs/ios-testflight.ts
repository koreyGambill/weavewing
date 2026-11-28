import * as fs from "node:fs";
import * as path from "node:path";

import { ConcurrencyGroup, definePipeline } from "@sparkwing/sdk";

import { checkout, checkoutArgs, git, logged } from "../lib/checkout.ts";

const STAGES = ["check", "archive", "upload"] as const;
const BUNDLE_ID = "dev.wingstack.weavewing.mobile";

definePipeline({
  name: "IosTestflight",
  short: "Test, archive and upload Weavewing for iPhone on the local Mac",
  help:
    "Check runs the mobile typecheck and unit and component tests. Archive additionally builds " +
    "and checks the native archive. Upload signs that archive and sends it to App Store Connect. " +
    "Archive and upload require Xcode, CocoaPods and an Apple team. Upload requires --allow-risk prod.",
  args: [
    ...checkoutArgs,
    { name: "stage", type: "string", enum: STAGES, default: "check", description: "check, archive or upload" },
    { name: "apple-team", type: "string", description: "Apple Developer Team ID for archive and upload" },
  ],
  plan(p, run) {
    const stage = run.args.stage || "check";
    p.concurrency(new ConcurrencyGroup("weavewing-release", { capacity: 1 }));
    const job = p.job("ios-testflight").inline().cores(stage === "check" ? 2 : 4);

    const check = job.step("check", async (ctx) => {
      const co = checkout(ctx);
      if (git(co.root, "status", "--porcelain", "--untracked-files=all"))
        throw new Error("The iOS pipeline requires a clean worktree");
      if (stage !== "check") {
        if (process.platform !== "darwin") throw new Error("Run iOS archive and upload on the Mac with Xcode");
        if (!/^[A-Z0-9]{10}$/.test(ctx.args["apple-team"] ?? ""))
          throw new Error("Pass the 10-character Apple Developer Team ID with --apple-team");
        if (git(co.root, "ls-files", "apps/mobile/ios"))
          throw new Error("iOS prebuild regenerates apps/mobile/ios, which must be generated-only");
      }

      const commit = git(co.root, "rev-parse", "HEAD");
      const mobile = { ...co, root: path.join(co.root, "apps/mobile") };
      await logged(ctx, mobile, "mobile-typecheck", ["vp", "run", "typecheck"]);
      await logged(ctx, mobile, "mobile-tests", ["vp", "run", "test"], { CI: "1" });
      return { commit };
    });

    if (stage === "check") return;

    const archive = job.step("archive", async (ctx) => {
      const co = checkout(ctx);
      const source = ctx.stepOutput(check);
      if (source?.commit !== git(co.root, "rev-parse", "HEAD") ||
          git(co.root, "status", "--porcelain", "--untracked-files=all"))
        throw new Error("The worktree changed after the mobile tests");

      const mobile = { ...co, root: path.join(co.root, "apps/mobile") };
      const team = ctx.args["apple-team"] ?? "";
      const env = {
        APP_VARIANT: "production",
        CI: "1",
        EXPO_NO_GIT_STATUS: "1",
        T3CODE_APPLE_TEAM_ID: team,
        T3CODE_IOS_LOCAL_ARCHIVE: "1",
        T3CODE_IOS_PERSONAL_TEAM: "0",
      };
      await logged(ctx, mobile, "prebuild-ios", [
        "pnpm", "exec", "expo", "prebuild", "--platform", "ios", "--clean", "--no-install",
      ], env);
      await logged(ctx, { ...mobile, root: path.join(mobile.root, "ios") }, "install-pods", ["pod", "install"], env);

      const archivePath = path.join(co.evidence, "Weavewing.xcarchive");
      const workspace = path.join(mobile.root, "ios", "Weavewing.xcworkspace");
      await logged(ctx, mobile, "archive-ios", [
        "xcodebuild", "-workspace", workspace, "-scheme", "Weavewing",
        "-configuration", "Release", "-destination", "generic/platform=iOS",
        "-archivePath", archivePath, "-jobs", "4",
        `DEVELOPMENT_TEAM=${team}`, "CODE_SIGNING_ALLOWED=NO", "archive",
      ], env);

      const app = path.join(archivePath, "Products", "Applications", "Weavewing.app");
      const packages = [
        { directory: app, id: BUNDLE_ID },
        { directory: path.join(app, "PlugIns", "ExpoWidgetsTarget.appex"), id: `${BUNDLE_ID}.widgets` },
        { directory: path.join(app, "PlugIns", "expo-sharing-extension.appex"), id: `${BUNDLE_ID}.sharing` },
      ];
      for (const { directory, id } of packages) {
        const plist = path.join(directory, "Info.plist");
        const result = await ctx.exec(["plutil", "-extract", "CFBundleIdentifier", "raw", plist]).run();
        if (String(result.stdout).trim() !== id) throw new Error(`Expected ${id} in ${plist}`);
      }
      if (!fs.statSync(path.join(app, "main.jsbundle")).size)
        throw new Error("The archive contains an empty application bundle");
      const receipt = { commit: source.commit, archivePath, bundleId: BUNDLE_ID };
      fs.writeFileSync(path.join(co.evidence, "ios-archive.json"), JSON.stringify(receipt, null, 2));
      return receipt;
    }).needs(check);

    if (stage !== "upload") return;

    job.step("upload", async (ctx) => {
      const co = checkout(ctx);
      const built = ctx.stepOutput(archive);
      if (!built) throw new Error("No verified iOS archive is available to upload");
      const plist = path.join(co.evidence, "UploadOptions.plist");
      const options = {
        method: "app-store-connect",
        destination: "upload",
        signingStyle: "automatic",
        teamID: ctx.args["apple-team"] ?? "",
        manageAppVersionAndBuildNumber: true,
      };
      fs.writeFileSync(plist, JSON.stringify(options));
      await ctx.exec(["plutil", "-convert", "xml1", plist]).run();
      await logged(ctx, co, "upload-testflight", [
        "xcodebuild", "-exportArchive", "-archivePath", built.archivePath,
        "-exportOptionsPlist", plist, "-allowProvisioningUpdates",
      ]);
      return built;
    }).needs(archive).risk("prod").result();
  },
});
