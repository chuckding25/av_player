import SwiftUI
import AVFoundation

@main
struct JAVLibraryApp: App {
    @StateObject private var settings = ServerSettings()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(settings)
                .onAppear { AudioSession.activate() }
        }
    }
}

/// 播放用的音频会话：让视频切到后台时不被系统立刻掐断。
/// 注意这不等于「后台播放」——iOS 会在页面不可见时暂停 video，
/// 这里只是避免音频被系统静音键/来电打断得太早。
enum AudioSession {
    static func activate() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .moviePlayback, options: [.allowAirPlay, .allowBluetooth])
            try session.setActive(true)
        } catch {
            NSLog("[jav] audio session failed: \(error.localizedDescription)")
        }
    }
}
