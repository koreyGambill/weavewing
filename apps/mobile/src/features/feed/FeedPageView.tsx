import { artifactHtmlDocument, type ChannelPostPage, type EnvironmentId } from "@weave/contracts";
import {
  FEED_PAGE_BODY_CSS,
  htmlRenderFrameHeight,
  htmlRenderStylesheet,
} from "@weave/shared/htmlRender";
import { useEffect, useEffectEvent, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { Button } from "../../components/ui/Button";
import { useAssetUrlState } from "../../state/assets";
import { useHtmlRenderTheme } from "../threads/HtmlRenderWebView";
import { disarmedFeedPage, feedPageRequest } from "./feedPage.logic";
import { openFeedLink } from "./openFeedLink";

const COLLAPSED_HEIGHT = 360;
/** Allowed only so that every address reaches our own refusal; any other is opened by the system. */
const ALL_ORIGINS = ["*"];

/**
 * A post's HTML page, closed off: it runs no script, loads nothing and goes nowhere. A tapped web
 * link asks first, like every link in a channel. The app reads the file, so the page never learns
 * its signed address.
 */
export function FeedPageView({
  environmentId,
  page,
  title,
  onFailed,
}: {
  readonly environmentId: EnvironmentId;
  readonly page: ChannelPostPage;
  readonly title: string;
  /** The page cannot be read or shown; the post then shows its text. */
  readonly onFailed: () => void;
}) {
  const theme = useHtmlRenderTheme();
  const [html, setHtml] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(0);
  const asset = useAssetUrlState(html === null ? environmentId : null, {
    _tag: "attachment",
    attachmentId: page.attachmentId,
    mimeType: "text/html",
    disposition: "inline",
  });
  const url = asset._tag === "Success" ? asset.url : null;
  const missing = html === null && asset._tag === "Failure";
  const fail = useEffectEvent(onFailed);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads the page's file from the environment
  useEffect(() => {
    if (missing) fail();
    if (url === null) return;
    const request = new AbortController();
    void fetch(url, { signal: request.signal })
      .then((response) => (response.ok ? response.text() : null))
      .catch(() => null)
      .then((text) => {
        if (request.signal.aborted) return;
        if (text === null) fail();
        else setHtml(text);
      });
    return () => request.abort();
  }, [missing, url]);
  const fullHeight = htmlRenderFrameHeight({ ...page, title }, width);
  const cut = fullHeight > COLLAPSED_HEIGHT + 24;
  const height = cut && !expanded ? COLLAPSED_HEIGHT : fullHeight;
  return (
    <View className="gap-2">
      <View
        className="overflow-hidden rounded-xl border border-border bg-background"
        style={{ height }}
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        {html === null || width === 0 ? null : (
          <WebView
            accessibilityLabel={title}
            style={{ height: fullHeight, flex: 0, backgroundColor: "transparent" }}
            source={{
              html: artifactHtmlDocument(disarmedFeedPage(html), theme.appearance, {
                stylesheet: `${htmlRenderStylesheet(theme)}${FEED_PAGE_BODY_CSS}`,
              }),
              baseUrl: "about:blank",
            }}
            javaScriptEnabled={false}
            domStorageEnabled={false}
            incognito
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
            onShouldStartLoadWithRequest={(request) => {
              const decision = feedPageRequest(request);
              if (decision.ask !== null) openFeedLink(decision.ask);
              return decision.allow;
            }}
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
    </View>
  );
}
