import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var settings: ServerSettings
    @Environment(\.dismiss) private var dismiss

    @State private var draft = ""
    @State private var probing = false
    @State private var result: ServerSettings.ProbeResult?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("http://192.168.1.100:7788", text: $draft)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                } header: {
                    Text("宿主地址")
                } footer: {
                    Text("在电脑上运行 node server.mjs，用启动时打印的「局域网」地址填这里。手机和电脑必须在同一个 Wi-Fi 下。")
                }

                Section {
                    Button {
                        Task { await probe() }
                    } label: {
                        HStack {
                            Text("测试连接")
                            Spacer()
                            if probing { ProgressView() }
                        }
                    }
                    .disabled(probing)

                    if let result {
                        Label(result.message, systemImage: result.isOK ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(result.isOK ? .green : .orange)
                            .font(.footnote)
                    }
                }

                Section {
                    Button("保存并重新加载") {
                        settings.baseURL = draft
                        dismiss()
                    }
                    .disabled(draft.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
            }
            .onAppear { draft = settings.baseURL }
        }
    }

    private func probe() async {
        probing = true
        result = nil
        settings.baseURL = draft
        result = await settings.probe()
        probing = false
    }
}
