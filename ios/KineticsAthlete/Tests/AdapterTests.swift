import CoreLocation
import XCTest
import KineticsCore
@testable import KineticsAthlete

/// The app's adapters around Apple frameworks, run in the iOS Simulator (CI job "ios-app").
@MainActor
final class AdapterTests: XCTestCase {
    func testCoreLocationValuesBecomeFixesWithUnknownsKept() throws {
        let t = Date(timeIntervalSince1970: 1_800_000_000)
        let moving = CLLocation(coordinate: .init(latitude: 37.3349, longitude: -122.009), altitude: 10,
                                horizontalAccuracy: 4, verticalAccuracy: 6, course: 90, courseAccuracy: 12,
                                speed: 3.2, speedAccuracy: 0.4, timestamp: t)
        let fix = LocationFix(moving, reduced: false)
        XCTAssertEqual(fix.horizontalAccuracy, 4)
        XCTAssertEqual(fix.speed, 3.2)
        XCTAssertEqual(fix.course, 90)
        let sample = try FixMapping.sample(from: fix, seq: 0, previous: nil).get()
        XCTAssertEqual(sample.heading, 90)
        XCTAssertEqual(sample.source.position, "ios.corelocation")

        // CLLocation without speed or course reports -1: unknown, never 0.
        let still = CLLocation(coordinate: .init(latitude: 37.3349, longitude: -122.009), altitude: 10,
                               horizontalAccuracy: 4, verticalAccuracy: 6, timestamp: t)
        let s2 = try FixMapping.sample(from: LocationFix(still, reduced: false), seq: 1, previous: nil).get()
        XCTAssertNil(s2.speed)
        XCTAssertNil(s2.heading)
        // Approximate location is refused.
        XCTAssertEqual(FixMapping.sample(from: LocationFix(still, reduced: true), seq: 2, previous: nil),
                       .failure(FixRejectionError(.reducedAccuracy)))
    }

    func testTheJoinIsKeptInTheKeychainAndForgotten() throws {
        CredentialStore.clear()
        XCTAssertNil(CredentialStore.load())
        let credential = try JSONDecoder().decode(DeviceCredential.self, from: Data("""
            {"sessionId":"ses_test","sessionName":"Test","deviceId":"dev_test","label":"Sim","marker":"7",
             "synthetic":true,"credential":"kd_not_a_real_credential","expiresAt":"2099-01-01T00:00:00.000Z"}
            """.utf8))
        var join = ActiveJoin(server: URL(string: "https://kinetics.school.example")!, organization: "Synthetic School",
                              teamName: nil, credential: credential)
        do {
            try CredentialStore.save(join)
        } catch {
            // Unsigned test bundles may have no Keychain access in the Simulator; say so rather than pass silently.
            throw XCTSkip("Keychain not available to this test host: \(error)")
        }
        XCTAssertEqual(CredentialStore.load(), join)
        join.nextSeq = 42
        try CredentialStore.save(join)
        XCTAssertEqual(CredentialStore.load()?.nextSeq, 42)
        CredentialStore.clear()
        XCTAssertNil(CredentialStore.load())
    }
}
