import Foundation
import Testing
@testable import KineticsCore

/// P08-R01 audit batch ios-05: participant fields (#219), the sampling schedule (#218), the QR scanner (#221) and
/// the joined/interrupted launch state (#220).
@Suite struct Batch05JoinTests {
    struct ParticipantCase: Decodable { var name: String; var label: String; var marker: String; var field: String?; var problem: String? }
    struct Participants: Decodable { var valid: [ParticipantCase]; var invalid: [ParticipantCase] }

    /// The same cases the server's claim schema runs (packages/telemetry/src/ios-contract.test.ts).
    @Test func participantFieldsAreCheckedAsTheServerChecksThem() throws {
        let f = try JSONDecoder().decode(Participants.self, from: ContractTests.fixture("participants"))
        for c in f.valid {
            #expect(ParticipantFields.problem(.label, c.label) == nil, "\(c.name)")
            #expect(ParticipantFields.problem(.marker, c.marker) == nil, "\(c.name)")
            #expect(ParticipantFields.message(.label, c.label) == nil && ParticipantFields.message(.marker, c.marker) == nil)
        }
        for c in f.invalid {
            let field = try #require(ParticipantFields.Field(rawValue: c.field ?? ""))
            let other: ParticipantFields.Field = field == .label ? .marker : .label
            let text = field == .label ? c.label : c.marker
            let expected: ParticipantFields.Problem = c.problem == "blank" ? .blank : .tooLong(max: ParticipantFields.maxLength(field))
            #expect(ParticipantFields.problem(field, text) == expected, "\(c.name)")
            // Only the field at fault: the other one is kept as typed, for correction.
            #expect(ParticipantFields.problem(other, field == .label ? c.marker : c.label) == nil, "\(c.name)")
            #expect(ParticipantFields.message(field, text) != nil, "\(c.name)")
        }
    }

    @Test func theLimitsAreInclusiveAndUntouchedBlankFieldsSayNothingYet() {
        #expect(ParticipantFields.problem(.label, String(repeating: "x", count: 60)) == nil)
        #expect(ParticipantFields.problem(.label, String(repeating: "x", count: 61)) == .tooLong(max: 60))
        #expect(ParticipantFields.problem(.marker, "12") == nil)
        #expect(ParticipantFields.message(.marker, "ABCD") == "Use at most 3 characters (4 now). Some emoji and flags count as more than one.")
        #expect(ParticipantFields.message(.label, "", edited: false) == nil)
        #expect(ParticipantFields.message(.label, " ", edited: true) == "Enter your name.")
    }

    @Test func aClaimIsBuiltOnlyFromFieldsTheServerAccepts() throws {
        let review = EnrollmentReview(code: "ABCDEF", lookup: try ReviewedEnrollmentTests.lookup(kind: "session_code", mode: "participants"))
        func attempt(_ label: String, _ marker: String) throws -> ReviewedEnrollment {
            let id = review.identity(label: label, marker: marker)
            var consent = DisclosureConsent()
            consent.setAgreed(true, for: id)
            consent.setAdultSelfTest(true, for: id)
            return try ReviewedEnrollment(review: review, identity: id, consent: consent)
        }
        #expect(try attempt("\u{FEFF}Pat\u{3000}", " 🏈🏈🏈 ").participant == Participant(label: "Pat", marker: "🏈🏈🏈"))
        #expect(throws: ReviewedEnrollment.Problem.participantIncomplete) { try attempt("Pat", "🇺🇸🇫🇷") }
        #expect(throws: ReviewedEnrollment.Problem.participantIncomplete) { try attempt(String(repeating: "é", count: 61), "P") }
    }
}
