import SwiftUI

struct VaultView: View {
  @ObservedObject var owner: Owner
  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        Label("OmO Vault", systemImage: owner.items == nil ? "lock.fill" : "lock.open").font(
          .title2.bold())
        Spacer()
        if owner.busy { ProgressView().controlSize(.small) }
        if owner.items != nil || owner.busy {
          Button("Lock now") { owner.lock() }.keyboardShortcut("l")
        }
      }
      Text("Offline prototype · Use synthetic keys only").foregroundStyle(.secondary)
      Group {
        if let items = owner.items {
          TabView {
            VStack(alignment: .leading) {
              HStack {
                Text("Draft credentials").font(.headline)
                Spacer()
                Button("Add item", systemImage: "plus") { owner.dialog = .enroll }
              }
              List(items, id: \.id) { item in
                row(item)
              }
            }.padding().tabItem { Label("Items", systemImage: "key") }
            List(owner.events.reversed(), id: \.id) { event in
              HStack {
                Text(event.at, format: .dateTime.month().day().hour().minute())
                Text(event.item.uuidString.prefix(8)).monospaced()
                Text(event.outcome.rawValue)
                if let reference = event.reference {
                  Text(reference.uuidString.prefix(8)).monospaced()
                }
                if let tokens = event.tokens { Text("\(tokens) tokens") }
              }
            }.tabItem { Label("Activity", systemImage: "clock") }
          }
        } else {
          VStack(spacing: 16) {
            Image(systemName: "lock.shield").font(.system(size: 44)).foregroundStyle(.tint)
            Text("Unlock with your Mac").font(.title)
            Text("Each draft still needs your approval.").foregroundStyle(.secondary)
            Button("Unlock") { owner.perform(.unlock) }.buttonStyle(.borderedProminent)
            Button("Create a local vault") { owner.perform(.create) }
          }.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }.disabled(owner.busy)
      if !owner.notice.isEmpty { Text(owner.notice).font(.callout) }
    }.padding(24).frame(minWidth: 600, minHeight: 440)
      .sheet(item: $owner.dialog) { dialog in
        Editor(owner: owner, dialog: dialog)
      }
  }

  private func row(_ item: Item) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 4) {
        Text("\(item.account.profile) / \(item.account.label)").bold()
        Text(
          "\(item.account.routine) v\(item.account.version) · \(item.access == .ask ? "Ask every time":"Never")"
        ).foregroundStyle(.secondary)
      }
      Spacer()
      Button("Review test") { owner.review(item) }.disabled(item.access != .ask)
      Menu("Manage") {
        Button(item.access == .ask ? "Revoke access" : "Ask every time") {
          owner.perform(.access(item, item.access == .ask ? .never : .ask))
        }
        Button("Rotate key") { owner.dialog = .rotate(item) }
        Button("Delete", role: .destructive) { owner.dialog = .delete(item) }
      }.fixedSize()
    }.padding(.vertical, 6)
  }
}

private struct Editor: View {
  @ObservedObject var owner: Owner
  let dialog: Dialog
  @State private var profile = ""
  @State private var label = ""
  @State private var routine = ""
  @State private var version = "1"
  @State private var secret = ""

  private var account: Account? {
    try? Account(profile: profile, label: label, routine: routine, version: Int(version) ?? 0)
  }
  private var valid: Bool {
    (1...4096).contains(secret.utf8.count) && secret.utf8.allSatisfy({ (33...126).contains($0) })
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      switch dialog {
      case .enroll:
        Text("Add a draft credential").font(.title2.bold())
        Text("OpenAI · gpt-4.1-mini · Access starts at Never")
        Text("Use 1–64 letters, digits, underscores or hyphens per label.")
        Form {
          TextField("Profile", text: $profile)
          TextField("Account label", text: $label)
          TextField("Routine", text: $routine)
          TextField("Version", text: $version)
          SecureField("Synthetic API key", text: $secret).privacySensitive()
        }
        Button("Add item") {
          if let account { owner.perform(.enroll(account, Data(secret.utf8))) }
        }.disabled(account == nil || !valid)
      case .rotate(let item):
        Text("Replace \(item.account.profile) / \(item.account.label)").font(.headline)
        Text("Access resets to Never. The provider key remains valid at its source.")
        SecureField("New synthetic key", text: $secret).privacySensitive()
        Button("Rotate key") { owner.perform(.rotate(item, Data(secret.utf8))) }.disabled(!valid)
      case .delete(let item):
        Text("Delete \(item.account.profile) / \(item.account.label) from this Mac?").font(
          .headline)
        Text("This cannot be undone. The provider key remains valid at its source.")
        Button("Delete local item", role: .destructive) { owner.perform(.delete(item)) }
      case .review(let request):
        Text("Review one draft").font(.title2.bold())
        ScrollView { Text(verbatim: request.preview).fixedSize(horizontal: false, vertical: true) }
          .frame(height: 280)
        HStack {
          Button("Decline") { owner.answer(request, false) }
          Button("Approve once") { owner.answer(request, true) }.buttonStyle(
            .borderedProminent)
        }
      }
      Button("Cancel") { owner.dialog = nil }.keyboardShortcut(.cancelAction)
    }.padding(24).frame(width: 490).onDisappear {
      secret = ""
      if case .review(let request) = dialog { owner.answer(request, nil) }
    }
  }
}
