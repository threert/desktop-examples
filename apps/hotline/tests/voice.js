// Voice path without a microphone: TTS speaks a line, then speech recognition transcribes a
// file made with `say -o` (the same recognizer the handset uses on live audio).
//   say -o /tmp/hotline-voice.aiff "show me the failing tests"
//   open -n out/Hotline.app --args --data-dir /tmp/hv --test $PWD/webgpu/hotline/tests/voice.js
(async () => {
  await globalThis.__hotline_boot;
  const T = globalThis.__hotline_test;
  const log = (...a) => console.log("[test]", ...a);
  const events = [];
  const prev = globalThis.__desktop_event;
  globalThis.__desktop_event = (kind, ev) => { if (kind === "voice") events.push(ev); prev(kind, ev); };
  const native = __native.desktop;
  log("voice available:", native.voiceAvailable());
  native.voiceSay("Hotline voice check.", "en-US");
  const t0 = Date.now();
  while (Date.now() - t0 < 8000 && !events.some((e) => e.ev === "say-end")) await T.wait(100);
  log("tts:", events.filter((e) => e.ev.startsWith("say")).map((e) => e.ev).join(","));
  native.voiceTranscribe("/tmp/hotline-voice.aiff", "en-US");
  const t1 = Date.now();
  while (Date.now() - t1 < 60000 && !events.some((e) => e.ev === "final" || e.ev === "error")) await T.wait(200);
  const fin = events.find((e) => e.ev === "final" || e.ev === "error");
  log("stt:", JSON.stringify(fin ?? "timeout"));
  native.writeText("/tmp/hotline-voice-result.json", JSON.stringify({ events }));
  T.exit(fin?.ev === "final" ? 0 : 1);
})();
