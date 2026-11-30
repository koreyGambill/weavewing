import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const webView = vi.hoisted(() => vi.fn());

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-webview", () => ({
  WebView: (props: unknown) => {
    webView(props);
    return null;
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("./FilePreviewFeedback", () => ({
  FilePreviewLoading: () => null,
  FilePreviewNotice: () => null,
}));
vi.mock("../../components/ui/LoadingStrip", () => ({ LoadingStrip: () => null }));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../lib/attachmentDownload", () => ({ downloadAttachmentForPreview: vi.fn() }));
vi.mock("../../lib/backHandler", () => ({ useHardwareBack: () => undefined }));
vi.mock("../../components/ui/useBarInset", () => ({ useContentTopInset: () => 0 }));

import { WorkspaceFileWebPreview } from "./WorkspaceFileWebPreview";

it("renders workspace documents without enabling JavaScript", async () => {
  webView.mockClear();
  const root = createRoot(document.createElement("div"));
  const uri = "https://example.test/preview.html";
  try {
    await act(async () => root.render(<WorkspaceFileWebPreview uri={uri} />));
    expect(webView).toHaveBeenCalledWith(
      expect.objectContaining({ source: { uri }, javaScriptEnabled: false }),
    );
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps scripting off when the URI takes the iOS PDF preview path", async () => {
  webView.mockClear();
  const root = createRoot(document.createElement("div"));
  const uri = "https://example.test/guide.pdf";
  try {
    await act(async () => root.render(<WorkspaceFileWebPreview uri={uri} />));
    expect(webView).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { uri },
        contentInsetAdjustmentBehavior: "never",
        javaScriptEnabled: false,
      }),
    );
  } finally {
    await act(async () => root.unmount());
  }
});
