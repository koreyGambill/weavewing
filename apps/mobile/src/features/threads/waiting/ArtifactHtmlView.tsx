import { artifactHtmlDocument } from "@t3tools/contracts";
import { View } from "react-native";
import { WebView } from "react-native-webview";

const DOCUMENT_URL = "about:blank";
const HTML_FRAME_HEIGHT = 420;

/**
 * An HTML artifact as a static page, isolated like the desktop's sandboxed frame: no scripts,
 * message bridge, stored data or file access, and no navigation past the document itself.
 */
export function ArtifactHtmlView(props: {
  readonly html: string;
  readonly title: string;
  readonly colorScheme: "light" | "dark";
}) {
  return (
    <View
      style={{ height: HTML_FRAME_HEIGHT }}
      className="overflow-hidden rounded-2xl border border-border-subtle"
    >
      <WebView
        source={{
          html: artifactHtmlDocument(props.html, props.colorScheme),
          baseUrl: DOCUMENT_URL,
        }}
        accessibilityLabel={props.title}
        style={{ flex: 1, backgroundColor: "transparent" }}
        javaScriptEnabled={false}
        // A URL outside the whitelist is handed to the system to open, so let every request reach
        // the check below, which refuses all but the document's own anchors.
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={(request) => request.url.split("#", 1)[0] === DOCUMENT_URL}
        setSupportMultipleWindows={false}
        allowsLinkPreview={false}
        dataDetectorTypes="none"
        allowFileAccess={false}
        incognito
        cacheEnabled={false}
        nestedScrollEnabled
      />
    </View>
  );
}
