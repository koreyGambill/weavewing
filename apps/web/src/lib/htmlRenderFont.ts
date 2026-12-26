import interLatinUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import type { HtmlRenderFontFile } from "@weave/shared/htmlRender";

let loading: Promise<HtmlRenderFontFile | null> | undefined;

/** The app's bundled interface font, read once, or null when it cannot be read. */
export function loadHtmlRenderFont(): Promise<HtmlRenderFontFile | null> {
  loading ??= fetch(interLatinUrl)
    .then(async (response) =>
      response.ok
        ? {
            family: "Inter Variable",
            weight: "100 900",
            unicodeRange:
              "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD",
            data: await response.arrayBuffer(),
          }
        : null,
    )
    .catch(() => null);
  return loading;
}

const base64 = (data: ArrayBuffer) => {
  let binary = "";
  for (const byte of new Uint8Array(data)) binary += String.fromCharCode(byte);
  return btoa(binary);
};

let fontFace: Promise<string> | undefined;

/** The interface font as an embedded CSS rule, for a page that runs no script to receive it. */
export function htmlRenderFontFace(): Promise<string> {
  fontFace ??= loadHtmlRenderFont().then((font) =>
    font === null
      ? ""
      : `@font-face{font-family:"${font.family}";font-weight:${font.weight};unicode-range:${font.unicodeRange};src:url(data:font/woff2;base64,${base64(font.data)}) format("woff2")}`,
  );
  return fontFace;
}
