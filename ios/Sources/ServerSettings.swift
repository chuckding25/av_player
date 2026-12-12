import SwiftUI

/// 宿主地址设置：App 本身不内置 Node，必须连一台跑着 server.mjs 的电脑。
///
/// 为什么这样设计
/// --------------
/// 完整的「宿主内嵌」方案需要把 Node（或等价的 JS 运行时 + 全部网络栈）
/// 塞进 App，工作量和风险都远超第一阶段。先做瘦客户端的好处是：
///   - 今天就能装到手机上，验证整条 GitHub 构建链路
///   - 服务端仍然是最原始、最完整的 dsh-jav-plugin（curl / spawn Chrome 都在）
///   - 后续把宿主内嵌时，前端与 API 契约完全不用动
///
/// 地址存 UserDefaults，支持局域网 IP 与自定义端口。
final class ServerSettings: ObservableObject {
    private static let key = "jav.server.baseURL"
    private static let defaultURL = "http://192.168.1.100:7788"

    @Published var baseURL: String {
        didSet { UserDefaults.standard.set(baseURL, forKey: Self.key) }
    }

    init() {
        baseURL = UserDefaults.standard.string(forKey: Self.key) ?? Self.defaultURL
    }

    /// 规范化用户输入：允许只填 IP 或 host:port，自动补协议与端口。
    var normalizedURL: URL? {
        var text = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if !text.lowercased().hasPrefix("http://") && !text.lowercased().hasPrefix("https://") {
            text = "http://" + text
        }
        // 没写端口就补默认端口，避免连到 80 后一片空白
        if let url = URL(string: text), url.port == nil, var comps = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            comps.port = 7788
            return comps.url
        }
        return URL(string: text)
    }

    /// 探测宿主是否可达，用于设置页给用户即时反馈。
    func probe() async -> ProbeResult {
        guard let base = normalizedURL else {
            return .failure("地址格式不正确")
        }
        var request = URLRequest(url: base.appendingPathComponent("plugins/dsh-jav/api/health"))
        request.timeoutInterval = 6
        request.cachePolicy = .reloadIgnoringLocalCacheData
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                return .failure("响应无效")
            }
            guard http.statusCode == 200 else {
                return .failure("宿主返回 HTTP \(http.statusCode)")
            }
            if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let ok = json["ok"] as? Bool, ok {
                return .success("连接正常")
            }
            return .failure("宿主响应格式不对")
        } catch {
            return .failure("连不上：\(error.localizedDescription)")
        }
    }

    enum ProbeResult {
        case success(String)
        case failure(String)

        var message: String {
            switch self {
            case .success(let text): return text
            case .failure(let text): return text
            }
        }
        var isOK: Bool {
            if case .success = self { return true }
            return false
        }
    }
}
