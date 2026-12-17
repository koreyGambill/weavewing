#!/bin/bash
# Runs the forward registry and address check on macOS. They import only Foundation, so the
# module's Expo bridge and tailcat itself stay out of the build.
set -euo pipefail
module_dir=$(cd "$(dirname "$0")/.." && pwd)
output=$(mktemp -d)
trap 'rm -rf "$output"' EXIT
xcrun --sdk macosx swiftc -swift-version 6 \
  "$module_dir/ios/TailcatForwardRegistry.swift" "$module_dir/tests/ios/main.swift" \
  -o "$output/tailcat-tests"
"$output/tailcat-tests" "$module_dir/tests/tailcat-addresses.json"
