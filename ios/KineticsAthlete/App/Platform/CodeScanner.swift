import SwiftUI
import VisionKit
import KineticsCore

/// Scans the coach's QR code with VisionKit (D-045). Only `https://<server>/enroll#CODE` is accepted, by
/// `QRScanIntake` in the caller; the picture is never kept. Every code of one callback is passed together, so two
/// codes in one frame are seen as such, and a scanner that cannot start or becomes unavailable is reported
/// instead of leaving the person aiming at nothing (#221).
struct CodeScanner: UIViewControllerRepresentable {
    let onPayloads: ([String]) -> Void
    let onFailure: (ScannerProblem) -> Void

    static var isAvailable: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                qualityLevel: .balanced, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        do {
            try scanner.startScanning()
        } catch {
            // Reported after this view update, never while SwiftUI is building the view.
            context.coordinator.reportLater(Self.problem(error))
        }
        return scanner
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ controller: DataScannerViewController, coordinator: Coordinator) {
        controller.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onPayloads: onPayloads, onFailure: onFailure) }

    static func problem(_ error: Error) -> ScannerProblem {
        guard let unavailable = error as? DataScannerViewController.ScanningUnavailable else { return .other }
        return problem(unavailable)
    }

    static func problem(_ unavailable: DataScannerViewController.ScanningUnavailable) -> ScannerProblem {
        switch unavailable {
        case .cameraRestricted: return .cameraNotAllowed
        case .unsupported: return .unsupported
        @unknown default: return .other
        }
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onPayloads: ([String]) -> Void
        let onFailure: (ScannerProblem) -> Void
        init(onPayloads: @escaping ([String]) -> Void, onFailure: @escaping (ScannerProblem) -> Void) {
            self.onPayloads = onPayloads; self.onFailure = onFailure
        }

        func reportLater(_ problem: ScannerProblem) {
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated { self?.onFailure(problem) }
            }
        }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
                         allItems: [RecognizedItem]) {
            // Every code in view, in one call: the caller takes one deliberate result (#221).
            let payloads = allItems.compactMap { item -> String? in
                if case .barcode(let code) = item { return code.payloadStringValue }
                return nil
            }
            if !payloads.isEmpty { onPayloads(payloads) }
        }

        func dataScanner(_ dataScanner: DataScannerViewController,
                         becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            onFailure(CodeScanner.problem(error))
        }
    }
}
