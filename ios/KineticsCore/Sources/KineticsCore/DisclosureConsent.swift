import Foundation

/// The person's answers on the disclosure screen, bound to the identity they were given for (#205). Agreement and
/// the adult self-test confirmation count only for the exact person, code and lookup shown when they were given:
/// choosing another roster entry, editing the name or marker, or going Back to the identity screen clears both,
/// and `isValid(for:)` checks the match again when the join is submitted.
public struct DisclosureConsent: Equatable, Sendable {
    /// Who the disclosure was read for. Text is compared trimmed, as it is sent.
    public struct Identity: Hashable, Sendable {
        public var code: String
        public var disclosureVersion: String
        public var athleteId: String?
        public var label: String
        public var marker: String
        /// "This is me" on an invitation.
        public var confirmedInvitee: Bool

        public init(code: String, disclosureVersion: String, athleteId: String? = nil, label: String = "",
                    marker: String = "", confirmedInvitee: Bool = false) {
            self.code = code; self.disclosureVersion = disclosureVersion; self.athleteId = athleteId
            // Trimmed exactly as the server trims (#219), so the text agreed to is the text stored.
            self.label = ParticipantFields.trimmed(label)
            self.marker = ParticipantFields.trimmed(marker)
            self.confirmedInvitee = confirmedInvitee
        }
    }

    public private(set) var agreed = false
    public private(set) var adultSelfTest = false
    /// The identity the current answers were given for.
    public private(set) var givenFor: Identity?

    public init() {}

    public mutating func setAgreed(_ value: Bool, for identity: Identity) {
        bind(identity)
        agreed = value
    }

    public mutating func setAdultSelfTest(_ value: Bool, for identity: Identity) {
        bind(identity)
        adultSelfTest = value
    }

    /// The identity changed (another roster entry, edited text): answers given for another identity are cleared.
    public mutating func identityChanged(to identity: Identity) {
        if let givenFor, givenFor != identity { clear() }
    }

    /// The person left the disclosure to edit who they are: they must read and agree again.
    public mutating func clear() {
        agreed = false; adultSelfTest = false; givenFor = nil
    }

    /// Whether the answers allow joining as `identity` now.
    public func isValid(for identity: Identity, needsAdultSelfTest: Bool) -> Bool {
        agreed && givenFor == identity && (!needsAdultSelfTest || adultSelfTest)
    }

    private mutating func bind(_ identity: Identity) {
        if givenFor != identity { clear(); givenFor = identity }
    }
}
