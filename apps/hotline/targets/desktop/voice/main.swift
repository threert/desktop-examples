// hotline-voice: the handset's ear and mouth, as a tiny on-demand helper process.
//
//   stdin  (JSON lines): {"cmd":"listen","locale":"zh-CN"} {"cmd":"stop"} {"cmd":"cancel"}
//                        {"cmd":"say","text":"…","locale":"zh-CN"} {"cmd":"hush"}
//                        {"cmd":"transcribe","file":"/path.aiff","locale":"en-US"} {"cmd":"quit"}
//   stdout (JSON lines): {"ev":"ready"} {"ev":"listening"} {"ev":"level","rms":0.1}
//                        {"ev":"partial","text":"…"} {"ev":"final","text":"…"}
//                        {"ev":"say-start"} {"ev":"say-word","loc":3,"len":2} {"ev":"say-end"}
//                        {"ev":"error","message":"…"}
//
// Speech-to-text is SFSpeechRecognizer (on-device when the locale has a local model);
// text-to-speech is AVSpeechSynthesizer. The host quits this process after a minute of silence.
import AVFoundation
import Foundation
import Speech

func emit(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

final class Voice: NSObject, AVSpeechSynthesizerDelegate {
    let engine = AVAudioEngine()
    var recognizer: SFSpeechRecognizer?
    var request: SFSpeechAudioBufferRecognitionRequest?
    var task: SFSpeechRecognitionTask?
    var lastText = ""
    var finalSent = true
    var tapInstalled = false
    var lastLevel = Date.distantPast
    let synth = AVSpeechSynthesizer()

    override init() {
        super.init()
        synth.delegate = self
    }

    func authorized(_ done: @escaping (String?) -> Void) {
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else {
                    done("speech recognition not authorized (\(status.rawValue)); allow it in System Settings → Privacy & Security → Speech Recognition")
                    return
                }
                AVCaptureDevice.requestAccess(for: .audio) { ok in
                    DispatchQueue.main.async { done(ok ? nil : "microphone not authorized; allow it in System Settings → Privacy & Security → Microphone") }
                }
            }
        }
    }

    func makeRecognizer(_ locale: String) -> SFSpeechRecognizer? {
        let id = locale.isEmpty ? Locale.current.identifier : locale
        return SFSpeechRecognizer(locale: Locale(identifier: id)) ?? SFSpeechRecognizer()
    }

    func listen(locale: String) {
        cancel(silent: true)
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        authorized { err in
            if let err { emit(["ev": "error", "message": err]); return }
            self.start(locale: locale)
        }
    }

    func start(locale: String) {
        guard let rec = makeRecognizer(locale), rec.isAvailable else {
            emit(["ev": "error", "message": "no speech recognizer for \(locale)"]); return
        }
        recognizer = rec
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        request = req
        lastText = ""
        finalSent = false
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buf, _ in
            req.append(buf)
            guard let self, let ch = buf.floatChannelData?[0] else { return }
            let n = Int(buf.frameLength)
            var sum: Float = 0
            for i in 0..<n { sum += ch[i] * ch[i] }
            let rms = n > 0 ? sqrt(sum / Float(n)) : 0
            let now = Date()
            if now.timeIntervalSince(self.lastLevel) > 0.066 {
                self.lastLevel = now
                emit(["ev": "level", "rms": Double(rms)])
            }
        }
        tapInstalled = true
        engine.prepare()
        do { try engine.start() } catch {
            emit(["ev": "error", "message": "audio engine: \(error.localizedDescription)"]); stopEngine(); return
        }
        task = rec.recognitionTask(with: req) { [weak self] result, error in
            guard let self else { return }
            DispatchQueue.main.async {
                if let r = result {
                    self.lastText = r.bestTranscription.formattedString
                    if r.isFinal { self.sendFinal() } else { emit(["ev": "partial", "text": self.lastText]) }
                }
                if error != nil { self.sendFinal() }
            }
        }
        emit(["ev": "listening", "onDevice": req.requiresOnDeviceRecognition, "locale": rec.locale.identifier])
    }

    func sendFinal() {
        if finalSent { return }
        finalSent = true
        emit(["ev": "final", "text": lastText])
        stopEngine()
        task = nil
        request = nil
    }

    func stopEngine() {
        if engine.isRunning { engine.stop() }
        if tapInstalled { engine.inputNode.removeTap(onBus: 0); tapInstalled = false }
    }

    func stop() {
        guard !finalSent else { return }
        stopEngine()
        request?.endAudio()
        // the recognizer finalizes shortly after endAudio; don't wait for it forever
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { self.sendFinal() }
    }

    func cancel(silent: Bool = false) {
        task?.cancel()
        task = nil
        request = nil
        stopEngine()
        if !finalSent && !silent { emit(["ev": "cancelled"]) }
        finalSent = true
    }

    func say(_ text: String, locale: String) {
        let u = AVSpeechUtterance(string: text)
        let lang = locale.isEmpty ? Locale.current.identifier.replacingOccurrences(of: "_", with: "-") : locale
        u.voice = AVSpeechSynthesisVoice(language: lang) ?? AVSpeechSynthesisVoice(language: String(lang.prefix(2)))
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 1.05
        u.pitchMultiplier = 1.15
        synth.speak(u)
    }

    func transcribe(file: String, locale: String) {
        authorized { err in
            if let err { emit(["ev": "error", "message": err]); return }
            guard let rec = self.makeRecognizer(locale) else { emit(["ev": "error", "message": "no recognizer"]); return }
            let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: file))
            if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
            self.recognizer = rec
            self.task = rec.recognitionTask(with: req) { result, error in
                DispatchQueue.main.async {
                    if let r = result, r.isFinal { emit(["ev": "final", "text": r.bestTranscription.formattedString, "file": file]) }
                    else if let error { emit(["ev": "error", "message": error.localizedDescription]) }
                }
            }
        }
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didStart u: AVSpeechUtterance) { emit(["ev": "say-start"]) }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, willSpeakRangeOfSpeechString r: NSRange, utterance u: AVSpeechUtterance) {
        emit(["ev": "say-word", "loc": r.location, "len": r.length])
    }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        if !s.isSpeaking { emit(["ev": "say-end"]) }
    }
    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) { emit(["ev": "say-end", "cancelled": true]) }
}

let voice = Voice()

func handle(_ line: String) {
    guard let data = line.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let cmd = obj["cmd"] as? String else { return }
    let locale = obj["locale"] as? String ?? ""
    switch cmd {
    case "listen": voice.listen(locale: locale)
    case "stop": voice.stop()
    case "cancel": voice.cancel()
    case "say": voice.say(obj["text"] as? String ?? "", locale: locale)
    case "hush": voice.synth.stopSpeaking(at: .word)
    case "transcribe": voice.transcribe(file: obj["file"] as? String ?? "", locale: locale)
    case "quit": exit(0)
    default: emit(["ev": "error", "message": "unknown command \(cmd)"])
    }
}

Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        DispatchQueue.main.async { handle(line) }
    }
    DispatchQueue.main.async { exit(0) }
}
emit(["ev": "ready"])
RunLoop.main.run()
