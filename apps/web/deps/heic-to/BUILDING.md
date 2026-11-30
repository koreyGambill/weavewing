# Rebuilding the pinned heic-to decoder

`apps/web/deps/heic-to-1.5.2-pinned-9f37f554.tgz` is [heic-to](https://github.com/hoppergee/heic-to)
1.5.2 with its HEVC decoder rebuilt from pinned source instead of the prebuilt blob the
npm package ships. The wrapper code and the two decoder entry points (`heic-to/csp` and
`heic-to/next`) are unchanged, so nothing in `apps/web` had to change to use it.

We rebuild the decoder because the published package carries a prebuilt asm.js blob whose
exact build inputs upstream never disclosed. This recipe pins every input (two C libraries,
the Emscripten toolchain, and the wrapper), so the decoder can be rebuilt byte for byte and
audited. The build is reproducible: two independent runs produce the same bytes.

The full upstream license texts are in `licenses/`. Attribution shown to users is in
`NOTICE.txt`, wired into the open-source notices through `third-party-licenses.config.json`.

## Pinned inputs

| Input           | Pin                             | SHA-256                                                                                                          | Source                                                                                                                  |
| --------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| libheif         | v1.22.2 release tarball         | `eea48e4841f83fbe51d029337ffd2d14512d0203015dad40b90213d872958af3`                                               | https://github.com/strukturag/libheif/releases/download/v1.22.2/libheif-1.22.2.tar.gz                                   |
| libde265        | 1.0.16 release tarball          | `b92beb6b53c346db9a8fae968d686ab706240099cdd5aff87777362d668b0de7`                                               | https://github.com/strukturag/libde265/releases/download/v1.0.16/libde265-1.0.16.tar.gz                                 |
| heic-to wrapper | 1.5.2 (npm)                     | `sha512-8Fns+lZHAWmz5U5IUxDeXKwIf3foBoKNPLxxFY4B0MkLjNuomEIHCoDbDE+x/llFK3NCEO1cu4+n3iUKY+Svmw==`                | https://registry.npmjs.org/heic-to/-/heic-to-1.5.2.tgz (git commit `f37af866f9aa6212ddc84b67a279c9f2386aba4f`)          |
| Emscripten      | 3.1.74                          | `emcc 3.1.74` build `1092ec30a3fb1d46b1782ff1b4db5094d3d06ae5`, clang `322eb1a92e6d4266184060346616fa0dbe39e731` | https://github.com/emscripten-core/emsdk (`./emsdk install 3.1.74`, release `c2655005234810c7c42e02a18e4696554abe0352`) |
| build script    | libheif's `build-emscripten.sh` | `6a8c8c06e2a640844459db109bc11b697b073864be4cec84e18dcc7c5bb7b74a`                                               | inside the libheif tarball above                                                                                        |

`./emsdk install 3.1.74` resolves to the content-addressed release
`c2655005234810c7c42e02a18e4696554abe0352` and fetches two fixed artifacts, which are the
reproducible toolchain pin:

- `https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/c2655005234810c7c42e02a18e4696554abe0352/wasm-binaries.tar.xz`
- `https://storage.googleapis.com/webassembly/emscripten-releases-builds/deps/node-v24.19.0-linux-x64.tar.xz`

## What is and is not in the decoder

- Decoder only. libde265 (HEVC) is the one codec. AOM/AV1, OpenJPEG, x265 encode, the
  uncompressed codec, and WebCodecs are all off, so their notices do not apply.
- No source patches. The wrapper README's one documented patch (an `llvm-nm` path for
  Homebrew) is not needed, because the script already uses `$EMSDK/upstream/bin/llvm-nm`.
- libde265: `emconfigure ./configure --enable-static --disable-shared --disable-sse
  --disable-dec265 --disable-sherlock265`, then `emmake make`, at `-O3`.
- libheif: `emcmake cmake` with `-DENABLE_MULTITHREADING_SUPPORT=OFF -DWITH_GDK_PIXBUF=OFF
  -DWITH_EXAMPLES=OFF -DBUILD_SHARED_LIBS=OFF -DENABLE_PLUGIN_LOADING=OFF
  -DCMAKE_BUILD_TYPE=Release`, linking the static libde265.
- Final link (`emcc`): `-O3 -sMODULARIZE -sEXPORT_NAME=libheif -sWASM_ASYNC_COMPILATION=0
  -sALLOW_MEMORY_GROWTH -std=c++11 -lembind --post-js post.js`. `-sWASM=0` emits asm.js, not
  WebAssembly, matching the form the package shipped.

The two decoder blobs differ only in two flags:

- `src/lib/libheif.js` (default and `heic-to/next`): `USE_WASM=0`.
- `src/lib/libheif-without-unsafe-eval.js` (`heic-to/csp`): `USE_WASM=0 USE_UNSAFE_EVAL=0`,
  so the blob contains no `eval` and no `new Function`.

## Rebuild the two decoder blobs

```sh
# toolchain
git clone https://github.com/emscripten-core/emsdk.git
( cd emsdk && ./emsdk install 3.1.74 && ./emsdk activate 3.1.74 )
source emsdk/emsdk_env.sh

# sources (verify the SHA-256 digests above)
curl -LO https://github.com/strukturag/libheif/releases/download/v1.22.2/libheif-1.22.2.tar.gz
curl -LO https://github.com/strukturag/libde265/releases/download/v1.0.16/libde265-1.0.16.tar.gz
tar xf libheif-1.22.2.tar.gz

# default / heic-to/next blob
mkdir A && ( cd A && cp ../libde265-1.0.16.tar.gz . \
  && LIBDE265_VERSION=1.0.16 USE_WASM=0 bash ../libheif-1.22.2/build-emscripten.sh ../libheif-1.22.2 )
# A/libheif.js  -> heic-to src/lib/libheif.js

# heic-to/csp blob
mkdir B && ( cd B && cp ../libde265-1.0.16.tar.gz . \
  && LIBDE265_VERSION=1.0.16 USE_WASM=0 USE_UNSAFE_EVAL=0 bash ../libheif-1.22.2/build-emscripten.sh ../libheif-1.22.2 )
# B/libheif.js  -> heic-to src/lib/libheif-without-unsafe-eval.js
```

Expected decoder blobs:

| Blob                                     | Flags                          | SHA-256                                                            | Bytes     |
| ---------------------------------------- | ------------------------------ | ------------------------------------------------------------------ | --------- |
| `src/lib/libheif.js`                     | `USE_WASM=0`                   | `afa499852d70da6a2b60bace3085e696470cad43fc598e54f80d4184f8d7ef1f` | 3,167,766 |
| `src/lib/libheif-without-unsafe-eval.js` | `USE_WASM=0 USE_UNSAFE_EVAL=0` | `75f8055f507f37531c6e6d4e6d202d1fb64884a88983fa6d1c75b85c79ac3052` | 3,165,821 |

## Rebuild the package and the tarball

```sh
# pristine wrapper (verify the sha512 integrity above)
curl -LO https://registry.npmjs.org/heic-to/-/heic-to-1.5.2.tgz
tar xf heic-to-1.5.2.tgz            # -> package/

# swap in the two rebuilt blobs, then rebuild dist with the wrapper's bundler
cp A/libheif.js package/src/lib/libheif.js
cp B/libheif.js package/src/lib/libheif-without-unsafe-eval.js
( cd package && npm install --no-save esbuild@0.28.2 && node esbuild.mjs )
```

`esbuild.mjs` bundles each decoder blob into its `dist` entry point, so the pinned decoder
ends up in the three bundles the package exports. Pin esbuild to 0.28.2 to reproduce these
dist bytes:

| File                   | SHA-256                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| `dist/heic-to.js`      | `f71e3e65f7f7b77d242bb21fb24d24db4ed658722b58a9ec76c3ea06e8509b18` |
| `dist/csp/heic-to.js`  | `83130970be9ab1247a564be4ddee1c0f807765b451fe014213ca92d4c73e469f` |
| `dist/next/heic-to.js` | `e576fe55b18db2688f6c7d92bf7ea8fba263a6621b667039f6270ea72893d28b` |

Trim to the files the three exports need plus the source that rebuilds them, then pack with
fixed metadata so the tarball hashes the same every time:

```sh
rm -rf package/tmp package/example package/dist/iife
rm -f  package/dist/heic-to.min.js package/dist/csp/heic-to.min.js
find package -type d -exec chmod 755 {} + ; find package -type f -exec chmod 644 {} +
tar --sort=name --format=gnu --mtime='2020-01-01 00:00:00Z' \
    --owner=0 --group=0 --numeric-owner -cf heic-to.tar package
gzip -n -9 -c heic-to.tar > heic-to-1.5.2-pinned-<sha8>.tgz
```

The committed tarball `heic-to-1.5.2-pinned-9f37f554.tgz` is 3,686,810 bytes,
SHA-256 `9f37f5543151e8ff08ef5dac41536461ef9e8033ab9fbfa36b035800457a9e65`,
integrity `sha512-a/SUP3qAUdWEhMoGNKIpX21LYOrbpfLINvatbrlEv6x3+qWaPINx29fltsJ25ET7z1wzWfPf/u9sez0+GaO/cQ==`.
The 8-hex suffix in the filename is the first 8 characters of that SHA-256.

## Verifying the decode

Both blobs decode libheif's canonical `example.heic`
(SHA-256 `7f8b363e4936c0666a25f64f3a92fda10bd8e5453be4592530b65a55dd98f3f2`, inside the libheif
tarball at `examples/example.heic`) to a 1280x854 RGBA image with SHA-256
`7f8f77c3e33f64338ebea81ce0102de5a0cf132061bef3176cad0373d7bada3b`, the same pixels the
package's prebuilt blob produces. Run the decode through heic-to's own `src/worker.js` path:
`new libheif.HeifDecoder()`, `decoder.decode(bytes)`, then `image.display(white, cb)`, and
hash the RGBA bytes.

## Replacing this tarball

Rebuild the blobs and the package with this recipe, pack deterministically, and name the
file for the first 8 characters of its SHA-256. Then update the `heic-to` entry in
`apps/web/package.json`, run `pnpm install` to refresh the lockfile, and update the version,
hashes, and filename here and in `NOTICE.txt`. Do not patch the tarball with a pnpm `patch`:
the next tarball would drop the patch with no trace.
