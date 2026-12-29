import { artifactHtmlDocument, type ChannelPostPage } from "@weave/contracts";
import { htmlRenderStylesheet } from "@weave/shared/htmlRender";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { useHtmlRenderTheme } from "../threads/HtmlRenderWebView";
import { feedPageHeight, feedPageViewIsPrivate } from "./feed.logic";
import { FeedPostBody } from "./FeedPostBody";

const COLLAPSED_HEIGHT = 360;
const UNMEASURED_HEIGHT = 320;
/** Allowed only so that every address reaches our own refusal; any other is opened by the system. */
const ALL_ORIGINS = ["*"];
/**
 * A box on a page cannot scroll by itself, so one around a table or code must not cut it off either:
 * the page moves sideways instead, once it is shown in full.
 */
const PAGE_CSS =
  "body{font:inherit;color:inherit;margin:0}.weave-page-link{text-decoration:underline dotted}:has(table,pre){overflow:visible!important}";

type CleanedPage = { readonly html: string; readonly links: boolean };

/**
 * A post's HTML page, already cleaned, in a view that is closed off as well: it runs no script,
 * loads nothing, keeps nothing and goes nowhere.
 */
function ClosedWebView(props: {
  readonly html: string;
  readonly title: string;
  /** Fills what it stands in when absent. */
  readonly height?: number;
  readonly scrolls: boolean;
  /** The view broke down. */
  readonly onFailed: () => void;
}) {
  const theme = useHtmlRenderTheme();
  return (
    <WebView
      accessibilityLabel={props.title}
      style={{
        ...(props.height === undefined ? { flex: 1 } : { height: props.height, flex: 0 }),
        backgroundColor: "transparent",
      }}
      source={{
        html: artifactHtmlDocument(props.html, theme.appearance, {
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
      onError={props.onFailed}
      onContentProcessDidTerminate={props.onFailed}
      onRenderProcessGone={props.onFailed}
      scrollEnabled={props.scrolls}
      bounces={false}
      nestedScrollEnabled={false}
    />
  );
}

const LinksNote = () => (
  <Text className="text-sm text-foreground-secondary">
    Links in this page don’t work on the phone.
  </Text>
);

/** The page in its post, in a frame whose height is known before it loads. */
export function FeedPageView({
  page,
  cleaned,
  open,
  title,
  body,
  onShowWhole,
  onFailed,
}: {
  readonly page: ChannelPostPage;
  /** Undefined while it is not ready. */
  readonly cleaned: CleanedPage | undefined;
  /** Far from the screen it is not, and only its frame stands there. */
  readonly open: boolean;
  /** The post's text, which stands in the frame while no page does, so the list does not move. */
  readonly body: string;
  readonly title: string;
  /** Opens a page whose height nobody knows, so no frame can show all of it. */
  readonly onShowWhole: () => void;
  readonly onFailed: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(0);
  const measured = feedPageHeight(page, title, width);
  const fullHeight = measured ?? UNMEASURED_HEIGHT;
  const cut = measured === null || fullHeight > COLLAPSED_HEIGHT + 24;
  const shows = expanded && measured !== null;
  return (
    <View className="gap-2">
      <View
        className="overflow-hidden rounded-xl border border-border bg-background"
        style={{ height: cut && !shows ? Math.min(COLLAPSED_HEIGHT, fullHeight) : fullHeight }}
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        {!cleaned || !open ? (
          <View className="p-3">
            <FeedPostBody body={body} collapsed />
          </View>
        ) : width === 0 ? null : (
          <ClosedWebView
            html={cleaned.html}
            title={title}
            height={fullHeight}
            scrolls={shows || !cut}
            onFailed={onFailed}
          />
        )}
      </View>
      {cut ? (
        <Button
          label={shows ? "Show less" : "Show all"}
          tone="outline"
          size="compact"
          onPress={() => (measured === null ? onShowWhole() : setExpanded(!expanded))}
        />
      ) : null}
      {cleaned?.links ? <LinksNote /> : null}
    </View>
  );
}

/** A post's page over the whole sheet, where it scrolls by itself. */
export function FeedWholePage(props: {
  readonly cleaned: CleanedPage;
  readonly title: string;
  readonly onFailed: () => void;
}) {
  const barOverlap = useBarOverlap();
  const insets = useSafeAreaInsets();
  return (
    <View
      className="flex-1 gap-2 bg-background"
      style={{ paddingTop: barOverlap, paddingBottom: insets.bottom }}
    >
      <ClosedWebView
        html={props.cleaned.html}
        title={props.title}
        scrolls
        onFailed={props.onFailed}
      />
      {props.cleaned.links ? (
        <View className="px-4 pb-2">
          <LinksNote />
        </View>
      ) : null}
    </View>
  );
}
