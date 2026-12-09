/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// One session at a time (dictation, a meeting, the level test), named by the
// id Atelier gives it. Every source runs through the same pipeline: canonical
// format, gain, levels, recognition and the recording part. Pausing drops
// audio, so segment times and the recording's length leave the pause out.
//
// A session ends in `stopped` (a stop lets recognition finish; a cancel, or a
// stop before `started`, ends it at once and keeps nothing), or in a fatal
// error. The helper takes the next `start` from then on. A microphone that
// drops out is opened afresh, or another one is; when none works the session
// ends with a fatal error after its last words.

import AVFoundation
import Foundation
import Speech

/// Session audio time: milliseconds since start, pauses excluded.
final class AudioClock {
  private let lock = NSLock()
  private var startedAt: UInt64?
  private var pausedAt: UInt64?
  private var pausedTotal: UInt64 = 0

  private func now() -> UInt64 { DispatchTime.now().uptimeNanoseconds }

  func start() {
    lock.lock()
    defer { lock.unlock() }
    if startedAt == nil { startedAt = now() }
  }

  func pause() {
    lock.lock()
    defer { lock.unlock() }
    if startedAt != nil, pausedAt == nil { pausedAt = now() }
  }

  func resume() {
    lock.lock()
    defer { lock.unlock() }
    if let pausedAt {
      pausedTotal += now() - pausedAt
      self.pausedAt = nil
    }
  }

  func nowMs() -> Double {
    lock.lock()
    defer { lock.unlock() }
    guard let startedAt else { return 0 }
    let end = pausedAt ?? now()
    return Double(end - startedAt - pausedTotal) / 1_000_000
  }
}

/// One source from capture to recognition and recording.
final class SourcePipeline {
  let source: String
  let recognizer: SourceRecognizer?
  private let gain: Float
  private let clock: AudioClock
  private let meter: LevelMeter?
  private let canonical = Canonicalizer()
  /// The recording this source's part goes into (the part is written beside it).
  private let recordTarget: URL?
  private let lock = NSLock()
  private var paused = false
  private var closed = false
  private var firstMs: Double?
  /// Frames on this source's timeline, silence fill included.
  private var frames: Double = 0
  private(set) var writer: PartWriter?
  private let onRecordingFailed: (Error) -> Void

  init(source: String, session: String, gain: Float, clock: AudioClock, levels: Bool, recognizer: SourceRecognizer?, recordTarget: URL?, onRecordingFailed: @escaping (Error) -> Void) {
    self.source = source
    self.gain = gain
    self.clock = clock
    meter = levels ? LevelMeter(session: session, source: source) : nil
    self.recognizer = recognizer
    self.recordTarget = recordTarget
    self.onRecordingFailed = onRecordingFailed
  }

  func process(_ sample: CMSampleBuffer) {
    guard let buffer = canonical.convert(sample) else { return }
    process(buffer)
  }

  func process(_ buffer: AVAudioPCMBuffer) {
    lock.lock()
    defer { lock.unlock() }
    guard !paused, !closed, buffer.frameLength > 0 else { return }
    let lengthMs = Double(buffer.frameLength) / framesPerMs
    let now = clock.nowMs()
    if firstMs == nil {
      let start = max(0, now - lengthMs)
      firstMs = start
      if let recordTarget {
        do {
          writer = try PartWriter(target: recordTarget, source: source, startMs: start)
        } catch {
          onRecordingFailed(error)
        }
      }
    }
    let first = firstMs ?? 0
    // A source that dropped out is padded with silence so the recording stays in step.
    let gapMs = now - (first + frames / framesPerMs + lengthMs)
    if gapMs > 250 {
      let fill = min(gapMs, 10_000) * framesPerMs
      write { try $0.writeSilence(frames: AVAudioFrameCount(fill)) }
      frames += fill
    }
    let atMs = first + frames / framesPerMs
    Levels.applyGain(buffer, gain)
    let level = Levels.measure(buffer)
    meter?.add(rms: level.rms, peak: level.peak, frames: buffer.frameLength)
    recognizer?.append(buffer, atMs: atMs, rms: level.rms)
    write { try $0.write(buffer) }
    frames += Double(buffer.frameLength)
  }

  private func write(_ body: (PartWriter) throws -> Void) {
    guard let writer else { return }
    do {
      try body(writer)
    } catch {
      writer.discard()
      self.writer = nil
      onRecordingFailed(error)
    }
  }

  func setPaused(_ value: Bool) {
    lock.lock()
    paused = value
    lock.unlock()
    if value { recognizer?.cut() }
  }

  func close() {
    lock.lock()
    closed = true
    lock.unlock()
  }
}

/// How long the microphone may deliver no buffers at all (not silence: no
/// audio) before its capture counts as stopped.
private let micQuietSeconds: Double = 6
/// After the first try to open a microphone fails, the waits before the next
/// tries (devices take a moment to switch after one is unplugged).
private let micRetryDelays: [Double] = [0.5, 1]
/// Capture that stops again this soon after coming back (or that gave no
/// audio since) won't hold: the session ends instead of restarting it over and over.
private let micRestartHoldSeconds: Double = 5

/// The engine choices a start waits for, one per language; filled on the control queue.
private final class StartChoices: @unchecked Sendable {
  var list: [EngineChoice?]

  init(_ count: Int) {
    list = Array(repeating: nil, count: count)
  }
}

/// State lives on the control queue, so it crosses tasks safely.
final class CaptureSession: @unchecked Sendable {
  /// starting until `started`; stopping from a stop, a cancel or a fatal error until `stopped`.
  private enum Phase {
    case starting, running, stopping, ended
  }

  let options: StartOptions
  private let queue: DispatchQueue
  private let clock = AudioClock()
  private var phase = Phase.starting
  private var pipelines: [SourcePipeline] = []
  private var micPipeline: SourcePipeline?
  private var mic: MicCapture?
  private var system: SystemAudioCapture?
  private var micDevice: AVCaptureDevice?
  private var recordingFailed = false
  /// The second language when both listen (bilingual).
  private var listeningSecond: String?
  private(set) var paused = false
  /// `interrupted` went out for the microphone, `restored` not yet.
  private var micLost = false
  /// Opening another microphone: the number of the next retry.
  private var micRetry: Int?
  /// When a lost microphone last came back (uptimeNs).
  private var micRestartedAt: UInt64?
  private var watchdog: DispatchSourceTimer?
  /// The session's length when it stopped listening.
  private var lengthMs: Double = 0
  private var merge: MergeJob?
  private var released = false
  private var whenEnded: [() -> Void] = []
  /// Called once, on the control queue, when the helper can take the next
  /// session: at `stopped`, or at a fatal error (a recording still being put
  /// together then finishes on its own).
  var onRelease: (() -> Void)?

  init(options: StartOptions, queue: DispatchQueue) {
    self.options = options
    self.queue = queue
  }

  /// The recording to write parts beside, its folder made.
  private func recordTarget() -> URL? {
    guard let path = options.recordPath else { return nil }
    let target = URL(fileURLWithPath: path)
    try? FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
    return target
  }

  private func pipeline(_ source: String, gain: Float, recognizer: SourceRecognizer?) -> SourcePipeline {
    let pipeline = SourcePipeline(source: source, session: options.session, gain: gain, clock: clock, levels: options.levels, recognizer: recognizer, recordTarget: recordTarget()) { [weak self] error in
      self?.queue.async {
        guard let self, !self.recordingFailed, self.phase != .ended else { return }
        self.recordingFailed = true
        emitError(session: self.options.session, source: source, .recordingFailed, "Recording stopped: \(error.localizedDescription)", fatal: false)
      }
    }
    pipelines.append(pipeline)
    return pipeline
  }

  // ── start ──

  /// Starts capture without ever prompting. Ends in `started`, or in a fatal
  /// error line and the helper free again; a stop or cancel meanwhile gives
  /// the start up (`stopped`), and what it was setting up is let go of.
  func start() {
    let o = options
    guard Permissions.microphone() == "granted" else { return failStart(.micDenied, "Microphone access is not allowed.", source: "mic") }
    guard o.transcribe else { return listen(mic: nil, system: nil, engine: nil) }
    guard Permissions.speech() == "granted" else { return failStart(.speechDenied, "Speech recognition is not allowed.") }
    // Each source gets its own recognizer, on the newer engine where it is ready (Engine.swift).
    let sources = o.meeting && Permissions.screen() == "granted" ? ["mic", "system"] : ["mic"]
    // Bilingual: the second language is set up beside the first, so the start takes no longer.
    let locales = [o.locale] + (o.secondaryLocale.map { [$0] } ?? [])
    let choices = StartChoices(locales.count)
    let group = DispatchGroup()
    for (index, locale) in locales.enumerated() {
      group.enter()
      Engines.make(session: o.session, locale: locale, contextualStrings: o.contextualStrings, sources: sources, dictation: !o.meeting, queue: queue) { choice in
        choices.list[index] = choice
        group.leave()
      }
    }
    group.notify(queue: queue) { [self] in
      guard let primary = choices.list.first ?? nil else { return failStart(.failed, "Speech recognition could not be set up.") }
      let secondary = choices.list.count > 1 ? choices.list[1] : nil
      let made = Array(primary.recognizers.values) + Array((secondary?.recognizers ?? [:]).values)
      // Given up meanwhile: `stopped` went out already.
      guard phase == .starting else { return made.forEach { $0.cancel() } }
      guard primary.recognizers["mic"] != nil else {
        made.forEach { $0.cancel() }
        return failStart(primary.missing, Engines.message(primary.missing, o.locale))
      }
      // Bilingual: the second language hears the same audio; Atelier keeps what fits for each stretch.
      var listening: [String: SourceRecognizer] = [:]
      for (source, first) in primary.recognizers {
        listening[source] = secondary?.recognizers[source].map { PairRecognizer(first, $0) } ?? first
      }
      // A source only the second language could hear isn't listened to.
      for (source, extra) in secondary?.recognizers ?? [:] where primary.recognizers[source] == nil { extra.cancel() }
      if secondary?.recognizers["mic"] != nil { listeningSecond = o.secondaryLocale }
      listen(mic: listening["mic"], system: listening["system"], engine: primary.engine)
    }
  }

  /// Starts the microphone, then system audio for a meeting, and prints `started`.
  private func listen(mic micRecognizer: SourceRecognizer?, system systemRecognizer: SourceRecognizer?, engine: SpeechEngine?) {
    let o = options
    let letGo = {
      micRecognizer?.cancel()
      systemRecognizer?.cancel()
    }
    let picked = Devices.pick(o.deviceId)
    guard let device = picked.device else {
      letGo()
      return failStart(.deviceMissing, "No microphone is connected.", source: "mic")
    }
    micPipeline = pipeline("mic", gain: o.micGain, recognizer: micRecognizer)
    clock.start()
    do {
      mic = try openMic(device)
    } catch {
      letGo()
      return failStart(.micBusy, error.localizedDescription, source: "mic")
    }
    micDevice = device
    let started: (Bool) -> Void = { [self] systemAudio in
      phase = .running
      startWatchdog()
      var line: [String: Any] = [
        "type": "started", "session": o.session, "mode": o.meeting ? "meeting" : "dictation",
        "onDevice": micRecognizer?.onDevice ?? false, "systemAudio": systemAudio,
        "deviceId": device.uniqueID, "locale": bcp47(o.locale), "fallbackDevice": picked.fallback,
      ]
      if let engine { line["engine"] = engine.rawValue }
      if let second = listeningSecond { line["secondaryLocale"] = bcp47(second) }
      emit(line)
    }
    guard o.meeting else { return started(false) }
    // The other side of a call needs Screen Recording; without it the microphone carries on alone.
    guard Permissions.screen() == "granted" else {
      systemRecognizer?.cancel()
      emitError(session: o.session, source: "system", .screenDenied, "Screen Recording is not allowed, so only the microphone is captured.", fatal: false)
      return started(false)
    }
    let systemPipeline = pipeline("system", gain: o.systemGain, recognizer: systemRecognizer)
    let systemCapture = SystemAudioCapture(apps: o.apps, onBuffer: { [weak systemPipeline] in systemPipeline?.process($0) }, onStopped: { [weak self] error in
      self?.queue.async { self?.systemStopped(error) }
    })
    Task {
      do {
        try await systemCapture.start()
        queue.async { [self] in
          // Given up meanwhile: the capture that just started is not wanted.
          guard phase == .starting else {
            Task { await systemCapture.stop() }
            return
          }
          system = systemCapture
          started(true)
        }
      } catch {
        queue.async { [self] in
          guard phase == .starting else { return }
          emitError(session: o.session, source: "system", .screenDenied, "System audio can't be captured: \(error.localizedDescription)", fatal: false)
          started(false)
        }
      }
    }
  }

  /// A start that can't go on: a fatal error line, and the helper is free again.
  private func failStart(_ code: HelperError, _ message: String, source: String? = nil) {
    guard phase == .starting else { return }
    phase = .ended
    mic?.stop()
    mic = nil
    for pipeline in pipelines { pipeline.close() }
    for recognizer in pipelines.compactMap(\.recognizer) { recognizer.cancel() }
    discardRecording()
    emitError(session: options.session, source: source, code, message, fatal: true)
    release()
    runWhenEnded()
  }

  /// A start given up before `started` (a cancel, or a stop): nothing was
  /// heard, so nothing is kept. Setup still under way finds the session over
  /// and lets go of what it made.
  private func abandon() {
    phase = .stopping
    lengthMs = clock.nowMs()
    mic?.stop()
    mic = nil
    for pipeline in pipelines { pipeline.close() }
    for recognizer in pipelines.compactMap(\.recognizer) { recognizer.cancel() }
    discardRecording()
    end(audio: NSNull())
  }

  // ── the microphone ──

  /// A fresh capture on `device`, feeding the microphone's pipeline.
  private func openMic(_ device: AVCaptureDevice) throws -> MicCapture {
    let pipeline = micPipeline
    let capture = MicCapture(onBuffer: { [weak pipeline] in pipeline?.process($0) }, onEvent: { [weak self] capture, event in
      self?.queue.async { self?.micEvent(capture, event) }
    })
    try capture.start(device: device)
    return capture
  }

  private func micEvent(_ capture: MicCapture, _ event: MicEvent) {
    // A capture already replaced, or a session no longer listening: old news.
    guard phase == .running, capture === mic else { return }
    switch event {
    case .interrupted:
      // macOS may end the interruption by itself; the watchdog restarts capture if no audio comes.
      micDropped()
    case .interruptionEnded:
      guard micLost else { return }
      micLost = false
      emit(["type": "restored", "session": options.session, "source": "mic", "capture": true])
    case .disconnected:
      replaceMic(because: nil)
    case .stopped(let why):
      replaceMic(because: why)
    }
  }

  /// Says once that the microphone dropped out; what was said so far becomes final.
  private func micDropped() {
    guard !micLost else { return }
    micLost = true
    emit(["type": "interrupted", "session": options.session, "source": "mic", "capture": true])
    micPipeline?.recognizer?.cut()
  }

  /// The microphone went away (`why` nil), or its capture stopped (`why`
  /// says how): a fresh capture, on the same device while it is there, else
  /// on another one. AVFoundation won't restart the old capture session.
  private func replaceMic(because why: String?) {
    guard micRetry == nil else { return }
    let old = mic
    micDropped()
    old?.stop()
    mic = nil
    // Restarted once already, and that didn't hold: end rather than loop.
    if why != nil, let at = micRestartedAt, !(old?.hasDelivered ?? false) || uptimeNs() - at < UInt64(micRestartHoldSeconds * 1_000_000_000) {
      return micFailed(why)
    }
    micRetry = 0
    tryMic(why)
  }

  private func tryMic(_ why: String?) {
    guard phase == .running, let attempt = micRetry else { return }
    for device in micCandidates(keepCurrent: why != nil) {
      guard let capture = try? openMic(device) else { continue }
      mic = capture
      micDevice = device
      micRetry = nil
      micRestartedAt = uptimeNs()
      micLost = false
      emit(["type": "restored", "session": options.session, "source": "mic", "capture": true])
      return
    }
    guard attempt < micRetryDelays.count else {
      micRetry = nil
      return micFailed(why)
    }
    micRetry = attempt + 1
    queue.asyncAfter(deadline: .now() + micRetryDelays[attempt]) { [weak self] in self?.tryMic(why) }
  }

  /// No microphone could be opened: device-missing when the microphone is
  /// gone, recording-failed when it is there but its capture won't run. Fatal,
  /// ending the session, unless the other side of a call is still captured.
  private func micFailed(_ why: String?) {
    let code: HelperError
    let message: String
    if why == nil || !(micDevice?.isConnected ?? false) {
      let any = !micCandidates(keepCurrent: true).isEmpty
      code = .deviceMissing
      message = any ? "The microphone was disconnected, and no other microphone could be used." : "No microphone is connected."
    } else {
      code = .recordingFailed
      message = "The microphone stopped and could not be started again. \(why ?? "")".trimmingCharacters(in: .whitespaces)
    }
    // A call goes on without the microphone: the other side is still heard and
    // recorded, so the session keeps running and Atelier says the mic is gone.
    if system != nil {
      emitError(session: options.session, source: "mic", code, message, fatal: false)
      return
    }
    failRunning(code, message)
  }

  /// Microphones to try, in order: the current one (while it is there, when
  /// `keepCurrent`), the system default, then every other input.
  private func micCandidates(keepCurrent: Bool) -> [AVCaptureDevice] {
    let current = micDevice?.uniqueID
    var seen = Set<String>()
    var list: [AVCaptureDevice] = []
    let all: [AVCaptureDevice?] = (keepCurrent ? [micDevice] : []) + [AVCaptureDevice.default(for: .audio)] + Devices.inputs()
    for case let device? in all where device.isConnected && !seen.contains(device.uniqueID) && (keepCurrent || device.uniqueID != current) {
      seen.insert(device.uniqueID)
      list.append(device)
    }
    return list
  }

  /// Capture can stop without a word (coreaudiod restarting, waking from
  /// sleep): no buffers at all for `micQuietSeconds` counts as stopped.
  private func startWatchdog() {
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 1, repeating: 1)
    timer.setEventHandler { [weak self] in self?.checkMic() }
    timer.resume()
    watchdog = timer
  }

  private func checkMic() {
    guard phase == .running, micRetry == nil, let capture = mic else { return }
    let now = uptimeNs()
    let last = capture.lastBufferAt
    guard now > last, now - last > UInt64(micQuietSeconds * 1_000_000_000) else { return }
    replaceMic(because: "No audio came from the microphone for \(Int(micQuietSeconds)) seconds.")
  }

  /// System audio stopped (permission withdrawn, display gone): try once more, then go on without it.
  private func systemStopped(_ error: Error) {
    guard phase == .running, let capture = system else { return }
    emit(["type": "interrupted", "session": options.session, "source": "system"])
    Task {
      do {
        try await capture.start()
        queue.async { [self] in
          // Stopped meanwhile: the capture that came back is not wanted.
          guard phase == .running, system === capture else {
            Task { await capture.stop() }
            return
          }
          emit(["type": "restored", "session": options.session, "source": "system"])
        }
      } catch {
        queue.async { [self] in
          guard phase == .running, system === capture else { return }
          system = nil
          emitError(session: options.session, source: "system", .screenDenied, "System audio stopped: \(error.localizedDescription)", fatal: false)
        }
      }
    }
  }

  // ── pause, stop, cancel ──

  func pause() {
    guard phase == .running, !paused else { return }
    paused = true
    clock.pause()
    for pipeline in pipelines { pipeline.setPaused(true) }
    emit(["type": "paused", "session": options.session])
  }

  func resume() {
    guard phase == .running, paused else { return }
    paused = false
    clock.resume()
    for pipeline in pipelines { pipeline.setPaused(false) }
    emit(["type": "resumed", "session": options.session])
  }

  /// Stops capture, lets recognition finish, merges the recording, prints
  /// `stopped`; `then` follows it. A start still under way is given up.
  func stop(_ then: (() -> Void)? = nil) {
    if let then { whenEnded.append(then) }
    switch phase {
    case .starting:
      // Nothing was heard yet: the start is given up, as with cancel.
      abandon()
    case .running:
      endCapture()
      finishRecognizers { [self] in
        // A cancel meanwhile said `stopped` already.
        guard phase == .stopping else { return }
        if options.transcribe, !pipelines.contains(where: { $0.recognizer?.heardText == true }) {
          emitError(session: options.session, .noSpeech, "No speech was heard.", fatal: false)
        }
        finishRecording()
      }
    case .stopping:
      // `stopped` follows the stop or error already under way.
      break
    case .ended:
      runWhenEnded()
    }
  }

  /// Ends at once: capture stops, recognition still running is dropped, the
  /// recording is thrown away (a merge under way too), and `stopped` says no
  /// audio. Works until `stopped`, after a stop too.
  func cancel() {
    switch phase {
    case .starting:
      abandon()
    case .running, .stopping:
      if phase == .running { endCapture() }
      // Synchronous: no line of theirs follows `stopped`.
      for recognizer in pipelines.compactMap(\.recognizer) { recognizer.cancel() }
      merge?.cancel()
      discardRecording()
      end(audio: NSNull())
    case .ended:
      break
    }
  }

  /// The microphone is gone for good mid-session: the last words go out
  /// first, then a fatal error ends the session for Atelier and frees the
  /// helper. The recording is still put together, and `stopped` follows.
  private func failRunning(_ code: HelperError, _ message: String) {
    guard phase == .running else { return }
    endCapture()
    finishRecognizers { [self] in
      guard phase == .stopping else { return }
      emitError(session: options.session, source: "mic", code, message, fatal: true)
      release()
      finishRecording()
    }
  }

  /// Stops listening: capture off, pipelines closed (no audio after this), the session's length kept.
  private func endCapture() {
    phase = .stopping
    lengthMs = clock.nowMs()
    watchdog?.cancel()
    watchdog = nil
    micRetry = nil
    mic?.stop()
    mic = nil
    for pipeline in pipelines { pipeline.close() }
    // Its last buffers meet a closed pipeline, so nothing waits for it to stop.
    if let systemCapture = system { Task { await systemCapture.stop() } }
    system = nil
  }

  /// Every recognizer's last finals, then `then` on the control queue.
  private func finishRecognizers(_ then: @escaping @Sendable () -> Void) {
    let group = DispatchGroup()
    for recognizer in pipelines.compactMap(\.recognizer) {
      group.enter()
      recognizer.finish { group.leave() }
    }
    group.notify(queue: queue, execute: then)
  }

  /// Merges the recording, when there is one, then prints `stopped`.
  private func finishRecording() {
    guard let path = options.recordPath else { return end(audio: NSNull()) }
    let job = MergeJob()
    merge = job
    Merger.merge(pipelines.compactMap(\.writer), into: URL(fileURLWithPath: path), job: job) { [self] result in
      queue.async { [self] in
        if merge === job { merge = nil }
        // A cancel meanwhile said `stopped` and threw the recording away.
        guard phase == .stopping else { return }
        switch result {
        case .success(let bytes):
          end(audio: ["path": path, "bytes": bytes])
        case .failure(let error):
          if !recordingFailed {
            emitError(session: options.session, .recordingFailed, "The recording could not be saved: \(error.localizedDescription)", fatal: false)
          }
          end(audio: NSNull())
        }
      }
    }
  }

  /// The recording's parts are deleted (a cancel, a start given up).
  private func discardRecording() {
    for writer in pipelines.compactMap(\.writer) { writer.discard() }
  }

  /// Prints `stopped` once; the helper is free for the next session.
  private func end(audio: Any) {
    guard phase != .ended else { return }
    phase = .ended
    emit(["type": "stopped", "session": options.session, "durationMs": ms(lengthMs), "audio": audio])
    release()
    runWhenEnded()
  }

  private func release() {
    guard !released else { return }
    released = true
    let notify = onRelease
    onRelease = nil
    notify?()
  }

  private func runWhenEnded() {
    let waiting = whenEnded
    whenEnded = []
    for then in waiting { then() }
  }
}

/// Runs commands one at a time and holds the one session.
final class Controller {
  let queue = DispatchQueue(label: "com.sennechin.atelier.speech.control")
  private var session: CaptureSession?
  private var transcriber: FileTranscriber?

  func handle(line: Data) {
    guard let json = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let cmd = json["cmd"] as? String else {
      emitError(.invalid, "Unreadable command.", fatal: false)
      return
    }
    queue.async { self.run(cmd, json) }
  }

  private func run(_ cmd: String, _ json: [String: Any]) {
    switch cmd {
    case "hello":
      emit(["type": "ready", "version": protocolVersion, "features": helperFeatures])
    case "permissions":
      emit(Permissions.report())
    case "request":
      Permissions.request((json["what"] as? String) ?? "") { emit(Permissions.report()) }
    case "devices":
      emit(Devices.report())
    case "locales":
      Locales.send()
    case "prepare":
      prepareSpeech(json)
    case "start":
      start(json)
    case "pause":
      // A session starting or ending ignores it.
      guard let session else { return idle() }
      session.pause()
    case "resume":
      guard let session else { return idle() }
      session.resume()
    case "stop":
      stop()
    case "cancel":
      cancel()
    case "transcribe":
      transcribe(json)
    case "recover":
      recover(json)
    case "authenticate":
      Auth.authenticate(id: (json["id"] as? String) ?? "", reason: (json["reason"] as? String) ?? "")
    case "frontmost":
      emit(Apps.frontmost())
    case "activate":
      if let pid = (json["pid"] as? NSNumber)?.int32Value { Apps.activate(pid) }
    case "watch-calls":
      CallWatchCommand.run(json)
    default:
      emitError(.invalid, "Unknown command \(cmd).", fatal: false)
    }
  }

  private func idle() {
    emitError(.invalid, "Nothing is recording.", fatal: false)
  }

  private func start(_ json: [String: Any]) {
    guard let options = StartOptions(json) else {
      emitError(session: json["session"] as? String, .invalid, "The start command is incomplete.", fatal: true)
      return
    }
    guard session == nil, transcriber == nil else {
      emitError(session: options.session, .busy, "Another session is running.", fatal: true)
      return
    }
    let next = CaptureSession(options: options, queue: queue)
    session = next
    // Set before starting: a start that fails at once frees the helper at once.
    next.onRelease = { [weak self, weak next] in
      guard let self, let next, self.session === next else { return }
      self.session = nil
    }
    next.start()
  }

  /// Ends the session, letting recognition finish (`stopped` follows); a
  /// start still under way is given up. A file transcription is cancelled.
  private func stop() {
    if let transcriber { return transcriber.cancel() }
    guard let session else { return idle() }
    session.stop()
  }

  /// Ends the session at once, dropping what is still being recognized and
  /// the recording; `stopped` follows with no audio. Answers like `stop`
  /// when nothing is running.
  private func cancel() {
    if let transcriber { return transcriber.cancel() }
    guard let session else { return idle() }
    session.cancel()
  }

  private func transcribe(_ json: [String: Any]) {
    guard let id = json["session"] as? String, let path = json["path"] as? String, let locale = json["locale"] as? String else {
      emitError(session: json["session"] as? String, .invalid, "The transcribe command is incomplete.", fatal: true)
      return
    }
    guard session == nil, transcriber == nil else {
      emitError(session: id, .busy, "Another session is running.", fatal: true)
      return
    }
    let strings = Array(((json["contextualStrings"] as? [String]) ?? []).prefix(100))
    // Bilingual: the file is heard once per language, and Atelier keeps what fits for each stretch.
    let second = (json["secondaryLocale"] as? String).flatMap { $0.isEmpty || $0 == locale ? nil : $0 }
    let url = URL(fileURLWithPath: path)
    let job = FileTranscriber(session: id, url: url, locale: locale, contextualStrings: strings, queue: queue, share: (0, second == nil ? 1 : 0.5), last: second == nil)
    transcriber = job
    job.run { [self] in
      guard transcriber === job else { return }
      guard let second, job.succeeded else {
        transcriber = nil
        return
      }
      let next = FileTranscriber(session: id, url: url, locale: second, contextualStrings: strings, queue: queue, share: (0.5, 1), last: true, quiet: true)
      transcriber = next
      next.run { [self] in
        if transcriber === next { transcriber = nil }
      }
    }
  }

  /// A recording a session never finished (Atelier crashed or was force quit,
  /// or its merge failed): merges the parts left beside `path` into it.
  /// Runs beside any session; the parts belong to no running one.
  private func recover(_ json: [String: Any]) {
    guard let id = json["id"] as? String, let path = json["path"] as? String else {
      emitError(.invalid, "The recover command is incomplete.", fatal: false)
      return
    }
    let target = URL(fileURLWithPath: path)
    let reply: (Any, String?) -> Void = { audio, error in
      var line: [String: Any] = ["type": "recovered", "id": id, "audio": audio, "durationMs": audio is NSNull ? 0 : ms(Merger.durationMs(of: target))]
      if let error { line["error"] = error }
      emit(line)
    }
    let found = Parts.leftBehind(target: target)
    let parts = found.filter { Parts.hasAudio($0.url) }
    // Parts with nothing in them (it stopped before the first frame) have nothing to give.
    for part in found where !parts.contains(where: { $0.url == part.url }) { try? FileManager.default.removeItem(at: part.url) }
    guard !parts.isEmpty else { return reply(NSNull(), nil) }
    Merger.merge(parts, into: target) { [self] result in
      queue.async {
        switch result {
        case .success(let bytes):
          reply(["path": path, "bytes": bytes], nil)
        case .failure(let error):
          reply(NSNull(), error.localizedDescription)
        }
      }
    }
  }

  /// Atelier went away: finish what is running (briefly), then exit.
  func shutdown(_ done: @escaping () -> Void) {
    queue.async { [self] in
      var finished = false
      let once = {
        guard !finished else { return }
        finished = true
        done()
      }
      queue.asyncAfter(deadline: .now() + 3, execute: once)
      transcriber?.cancel()
      if let session {
        session.stop { once() }
      } else {
        once()
      }
    }
  }
}
