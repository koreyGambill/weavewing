# apps/web vendored tarballs

Local npm tarballs that `apps/web/package.json` depends on through `file:deps/...`. pnpm
installs them from these bytes, so a clean `pnpm install --frozen-lockfile` needs no network
and no compiler for them.

## heic-to-1.5.2-pinned-9f37f554.tgz

[heic-to](https://github.com/hoppergee/heic-to) 1.5.2 with its HEVC decoder rebuilt from
pinned source, replacing the prebuilt asm.js blob the npm package ships. The wrapper and both
entry points (`heic-to/csp`, `heic-to/next`) are unchanged, so `imageCompression.ts` and
`imageDecode.worker.ts` import it exactly as before.

Pinning the build makes the decoder reproducible and auditable: the published blob's exact
build inputs were never disclosed, and this one rebuilds byte for byte from pinned source and
a pinned Emscripten toolchain. The reproducible recipe, which pins and fetches the upstream C
sources by digest, the upstream license texts, and the attribution wired into the open-source
notices are in [`heic-to/`](./heic-to/). Rebuild or replace the tarball by following
[`heic-to/BUILDING.md`](./heic-to/BUILDING.md).
