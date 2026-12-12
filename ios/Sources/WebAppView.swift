import SwiftUI
import WebKit

/// 承载影视库前端的 WKWebView。
///
/// 为什么要自定义而不用 SFSafariViewController
/// ------------------------------------------
///   1. SFSafariViewController 不能注入 JS、不能改 UA、不能拦 confirm，
///      而前端依赖这些（收藏清空要 confirm，115 需要特定 UA）。
///   2. 我们需要让视频内联播放（playsInline），SFSafariVC 在 iPhone 上会强制全屏。
///   3. 需要持久化 Cookie（115 登录态），并允许跨站 Cookie。
struct WebAppView: UIViewRepresentable {
    let baseURL: URL?

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsAirPlayForMediaPlayback = true
        config.preferences.isElementFullscreenEnabled = true
        // 让页面里的 localStorage / IndexedDB 能持久保存（收藏、足迹、进度都靠它）
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.allowsContentJavaScript = true

        // 前端有 5 处 window.confirm（清空收藏 / 足迹 / 数据）。
        // WKWebView 不会自己弹这些对话框 —— 必须由 WKUIDelegate 接管，
        // 否则表现为「点了没反应」，属于最难排查的一类静默失败。
        // 接管实现见下方 Coordinator 的 runJavaScriptConfirmPanelWithMessage。

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        // 用桌面 UA：部分片源站点对移动 UA 返回不同的（更差的）页面结构。
        // 但 115 的 lixianssp 又依赖 UA 选密钥体系，所以这里用 iPad 桌面 UA 折中。
        webView.customUserAgent = Self.userAgent

        context.coordinator.webView = webView
        load(into: webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        // 地址变更时重新加载
        if context.coordinator.loadedBase != baseURL {
            load(into: webView)
        }
    }

    private func load(into webView: WKWebView) {
        guard let baseURL else {
            webView.loadHTMLString(Self.placeholderHTML, baseURL: nil)
            return
        }
        let target = baseURL.appendingPathComponent("app/index.html")
        var request = URLRequest(url: target)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        webView.load(request)
    }

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    // MARK: - Coordinator

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        weak var webView: WKWebView?
        var loadedBase: URL?

        // 允许自签名/局域网 http（配合 Info.plist 的 ATS 例外）
        func webView(_ webView: WKWebView,
                     didReceive challenge: URLAuthenticationChallenge,
                     completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
               let trust = challenge.protectionSpace.serverTrust {
                completionHandler(.useCredential, URLCredential(trust: trust))
            } else {
                completionHandler(.performDefaultHandling, nil)
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loadedBase = webView.url
        }

        // window.alert / confirm / prompt 的兜底：即使用户脚本没生效也不会静默。
        func webView(_ webView: WKWebView,
                     runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping () -> Void) {
            presentAlert(title: nil, message: message, actions: [("好", { completionHandler() })])
        }

        func webView(_ webView: WKWebView,
                     runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping (Bool) -> Void) {
            presentAlert(title: nil, message: message, actions: [
                ("取消", { completionHandler(false) }),
                ("确定", { completionHandler(true) }),
            ])
        }

        func webView(_ webView: WKWebView,
                     runJavaScriptTextInputPanelWithPrompt prompt: String,
                     defaultText: String?,
                     initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping (String?) -> Void) {
            let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            alert.addTextField { $0.text = defaultText }
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in
                completionHandler(alert.textFields?.first?.text)
            })
            topController()?.present(alert, animated: true)
        }

        private func presentAlert(title: String?, message: String, actions: [(String, () -> Void)]) {
            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            for (label, handler) in actions {
                alert.addAction(UIAlertAction(title: label, style: .default) { _ in handler() })
            }
            topController()?.present(alert, animated: true)
        }

        private func topController() -> UIViewController? {
            // 注意：不要用 scene.keyWindow —— 它在 iOS 15+ 已废弃，且在多窗口场景下
            // 可能返回 nil，表现为 confirm 弹不出来、按钮「点了没反应」。
            // 正确做法是遍历 windows 找 isKeyWindow 的那个。
            let scene = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .first { $0.activationState == .foregroundActive }

            let window = scene?.windows.first(where: { $0.isKeyWindow }) ?? scene?.windows.first
            guard var controller = window?.rootViewController else { return nil }
            while let presented = controller.presentedViewController {
                controller = presented
            }
            return controller
        }
    }

    // MARK: - 常量

    /// 用桌面 Safari UA：片源站点的移动版页面结构差异大，
    /// 而前端的解析逻辑是按桌面版 DOM 写的。
    static let userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"

    static let placeholderHTML = """
    <!doctype html>
    <html><head><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>
      body { font: -apple-system-body; display:flex; align-items:center; justify-content:center;
             height:100vh; margin:0; background:#fff; color:#6b7280; text-align:center; padding:24px; }
    </style></head>
    <body><div>还没有配置宿主地址<br>点右上角齿轮，填入电脑上 server.mjs 打印的局域网地址</div></body></html>
    """
}
