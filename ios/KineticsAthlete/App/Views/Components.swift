import SwiftUI
import KineticsCore

/// Colours with a meaning (D-046). Status is never colour alone: every state also has a glyph and words.
enum Palette {
    static let up = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.29, green: 0.85, blue: 0.5, alpha: 1)
                                                                            : UIColor(red: 0.05, green: 0.47, blue: 0.22, alpha: 1) })
    static let warnBackground = Color(red: 0.99, green: 0.83, blue: 0.30)
    static let warnText = Color(red: 0.04, green: 0.05, blue: 0.07)
    static let down = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.98, green: 0.45, blue: 0.45, alpha: 1)
                                                                              : UIColor(red: 0.73, green: 0.11, blue: 0.11, alpha: 1) })
    static let subtle = Color(uiColor: .secondarySystemBackground)
    static let border = Color(uiColor: .separator)
}

/// A full-width button at least 50 points tall (touch targets ≥ 44).
struct BigButton: View {
    enum Kind { case primary, secondary, danger }
    let title: String
    var kind: Kind = .primary
    var enabled = true
    let action: () -> Void

    init(_ title: String, kind: Kind = .primary, enabled: Bool = true, action: @escaping () -> Void) {
        self.title = title; self.kind = kind; self.enabled = enabled; self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 50)
        }
        .buttonStyle(.borderedProminent)
        .tint(kind == .danger ? Palette.down : kind == .secondary ? Color(uiColor: .systemGray5) : Color.accentColor)
        .foregroundStyle(kind == .secondary ? Color.primary : Color(uiColor: .systemBackground))
        .disabled(!enabled)
    }
}

/// One screen: a title, its content, and the actions pinned at the bottom.
struct Screen<Content: View, Actions: View>: View {
    let title: String
    @ViewBuilder var content: Content
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(title)
                        .font(.title2.bold())
                        .accessibilityAddTraits(.isHeader)
                    content
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
            VStack(spacing: 8) { actions }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 12)
                .background(Color(uiColor: .systemBackground))
        }
    }
}

/// The step bar of the joining flow (A · Guided steps).
struct StepBar: View {
    static let steps = ["Code", "You", "Sharing", "Location", "Join"]
    let index: Int

    var body: some View {
        HStack(spacing: 4) {
            ForEach(Self.steps.indices, id: \.self) { i in
                Capsule()
                    .fill(i <= index ? Color.accentColor : Palette.border)
                    .frame(height: 4)
            }
        }
        .padding(.horizontal, 16)
        .accessibilityElement()
        .accessibilityLabel("Step \(index + 1) of \(Self.steps.count): \(Self.steps[index])")
    }
}

/// Outdoor, non-contact only (CLAUDE.md safety rules).
struct SafetyNote: View {
    var body: some View {
        Label("Outdoor, non-contact training only. Do not carry a phone in tackling or contact drills.",
              systemImage: "exclamationmark.triangle.fill")
            .font(.subheadline)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.warnBackground, in: RoundedRectangle(cornerRadius: 10))
            .foregroundStyle(Palette.warnText)
    }
}

struct SyntheticNote: View {
    var body: some View {
        Label("SYNTHETIC — a demonstration session. Its data is not anyone's real movement.", systemImage: "flask")
            .font(.subheadline.weight(.semibold))
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.subtle, in: RoundedRectangle(cornerRadius: 10))
    }
}

/// The session pass (B · Session pass): who, where and until when, stamped with its state.
struct PassCard<Extra: View>: View {
    enum State {
        case check, waiting, joined, live, closed
        var stamp: (glyph: String, text: String) {
            switch self {
            case .check: ("?", "Check")
            case .waiting: ("…", "Waiting for coach")
            case .joined: ("✓", "Joined")
            case .live: ("●", "Live")
            case .closed: ("■", "Closed")
            }
        }
    }

    let state: State
    let organization: String
    let session: String
    let name: String?
    let marker: String?
    let server: String
    let validUntil: String?
    @ViewBuilder var extra: Extra

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(organization.uppercased()).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    Text(session).font(.subheadline.weight(.semibold))
                }
                Spacer()
                Text("\(state.stamp.glyph) \(state.stamp.text)")
                    .font(.footnote.bold())
                    .foregroundStyle(state == .live ? Palette.up : Color.primary)
                    .accessibilityLabel("Pass: \(state.stamp.text)")
            }
            .padding(12)
            .background(Palette.subtle)
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("ATHLETE").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                    Text(name ?? "Choose below").font(.title2.bold())
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text("NO.").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                    Text(marker ?? "—").font(.largeTitle.bold().monospacedDigit())
                }
            }
            .padding(12)
            Rectangle()
                .stroke(style: StrokeStyle(lineWidth: 2, dash: [5]))
                .frame(height: 1)
                .foregroundStyle(Palette.border)
                .padding(.horizontal, 12)
                .accessibilityHidden(true)
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
                GridRow {
                    Text("Server").foregroundStyle(.secondary)
                    Text(server).frame(maxWidth: .infinity, alignment: .trailing).multilineTextAlignment(.trailing)
                }
                if let validUntil {
                    GridRow {
                        Text("Pass valid until").foregroundStyle(.secondary)
                        Text("\(validUntil) or session end").frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
            }
            .font(.subheadline)
            .padding(12)
            extra.padding([.horizontal, .bottom], 12)
        }
        .overlay(RoundedRectangle(cornerRadius: 18).stroke(state == .live ? Palette.up : Palette.border,
                                                           lineWidth: state == .live ? 3 : 1))
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Session pass")
    }
}

extension PassCard where Extra == EmptyView {
    init(state: State, organization: String, session: String, name: String?, marker: String?, server: String, validUntil: String?) {
        self.init(state: state, organization: organization, session: session, name: name, marker: marker,
                  server: server, validUntil: validUntil) { EmptyView() }
    }
}

enum Format {
    /// "12:05", or "1:02:05" past an hour.
    static func clock(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds))
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }

    static func time(_ iso: String?) -> String? {
        guard let iso, let date = WireTime.parse(iso) else { return nil }
        return date.formatted(date: .omitted, time: .shortened)
    }

    static func readings(_ n: Int) -> String { n == 1 ? "1 reading" : "\(n) readings" }
}
