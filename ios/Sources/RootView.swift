import SwiftUI

/// 根视图：没配地址时进设置页，配好后进 WebView。
struct RootView: View {
    @EnvironmentObject private var settings: ServerSettings
    @State private var showingSettings = false

    var body: some View {
        NavigationStack {
            WebAppView(baseURL: settings.normalizedURL)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle("影视库")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            showingSettings = true
                        } label: {
                            Image(systemName: "gearshape")
                        }
                    }
                }
                .sheet(isPresented: $showingSettings) {
                    SettingsView()
                        .environmentObject(settings)
                }
        }
    }
}
