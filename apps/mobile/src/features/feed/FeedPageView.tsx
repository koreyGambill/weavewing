import { artifactHtmlDocument, type ChannelPostPage } from "@weave/contracts";
import { htmlRenderFrameHeight, htmlRenderStylesheet } from "@weave/shared/htmlRender";
import { useState } from "react";
import { Platform, View } from "react-native";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useHtmlRenderTheme } from "../threads/HtmlRenderWebView";
import { feedPageViewIsPrivate } from "./feed.logic";
import { FeedPostBody } from "./FeedPostBody";

const COLLAPSED_HEIGHT = 360;
/** Allowed only so that every address reaches our own refusal; any other is opened by the system. */
const ALL_ORIGINS = ["*"];
/**
 * A box on a page cannot scroll by itself, so one around a table or code must not cut it off either:
 * the page moves sideways instead, once it is shown in full.
 */
const PAGE_CSS =
  "body{font:inherit;color:inherit;margin:0}.weave-page-link{text-decoration:underline dotted}:has(table,pre){overflow:visible!important}";

/**
 * A post's HTML page, already cleaned, in a view that is closed off as well: it runs no script,
 * loads nothing, keeps nothing and goes nowhere.
 */
export function FeedPageView({
  page,
  cleaned,
  open,
  title,
  body,
  onFailed,
}: {
  readonly page: ChannelPostPage;
  /** Undefined while it is not ready. */
  readonly cleaned: { readonly html: string; readonly links: boolean } | undefined;
  /** Far from the screen it is not, and only its frame stands there. */
  readonly open: boolean;
  /** The post's text, which stands in the frame while no page does, so the list does not move. */
  readonly body: string;
  readonly title: string;
  /** The view broke down. */
  readonly onFailed: () => void;
}) {
  const theme = useHtmlRenderTheme();
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(0);
  const fullHeight = htmlRenderFrameHeight({ ...page, title }, width);
  const cut = fullHeight > COLLAPSED_HEIGHT + 24;
  return (
    <View className="gap-2">
      <View
        className="overflow-hidden rounded-xl border border-border bg-background"
        style={{ height: cut && !expanded ? COLLAPSED_HEIGHT : fullHeight }}
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        {!cleaned || !open ? (
          <View className="p-3">
            <FeedPostBody body={body} collapsed />
          </View>
        ) : width === 0 ? null : (
          <WebView
            accessibilityLabel={title}
            style={{ height: fullHeight, flex: 0, backgroundColor: "transparent" }}
            source={{
              html: artifactHtmlDocument(cleaned.html, theme.appearance, {
                stylesheet: `${htmlRenderStylesheet(theme)}${PAGE_CSS}`,
                allowEmbeddedFonts: false,
              }),
              baseUrl: "about:blank",
            }}
            javaScriptEnabled={false}
            domStorageEnabled={false}
            incognito={feedPageViewIsPrivate(Platform.OS)}
            cacheEnabled={false}
            sharedCookiesEnabled={false}
            thirdPartyCookiesEnabled={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            allowsLinkPreview={false}
            dataDetectorTypes="none"
            mixedContentMode="never"
            setSupportMultipleWindows={false}
            geolocationEnabled={false}
            originWhitelist={ALL_ORIGINS}
            onShouldStartLoadWithRequest={({ url, isTopFrame }) =>
              url === "about:blank" && isTopFrame !== false
            }
            onError={onFailed}
            onContentProcessDidTerminate={onFailed}
            onRenderProcessGone={onFailed}
            scrollEnabled={expanded || !cut}
            bounces={false}
            nestedScrollEnabled={false}
          />
        )}
      </View>
      {cut ? (
        <Button
          label={expanded ? "Show less" : "Show all"}
          tone="outline"
          size="compact"
          onPress={() => setExpanded(!expanded)}
        />
      ) : null}
      {cleaned?.links ? (
        <Text className="text-sm text-foreground-secondary">
          Links in this page don’t work on the phone.
        </Text>
      ) : null}
    </View>
  );
}
