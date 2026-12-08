# atelier-speech.exe, the Windows speech helper

Atelier's speech helper for Windows. It does what
`native/speech` does on macOS, and speaks exactly the same JSON-lines protocol
v2: one command per line on stdin, one reply or event per
line on stdout, and nothing else on stdout. Main's parser
(`src/main/speech/protocol.ts`) cannot tell the two helpers apart;
`tests/speechProtocol.test.ts` runs a transcript from each
(`tests/fixtures/speech/*.jsonl`) through it to prove that.

## What runs where

| Source | How | With a `model` (on-device) | `source` |
|---|---|---|---|
| Microphone | `Windows.Media.SpeechRecognition.SpeechRecognizer`, continuous dictation (`MicRecognizer.cs`) | WASAPI capture of the chosen microphone into Parakeet (`LocalRecognizer.cs`) | `mic` |
| System audio | WASAPI loopback (NAudio.Wasapi), resampled to 16 kHz mono, into System.Speech's `SpeechRecognitionEngine` with a `DictationGrammar` through `SetInputToAudioStream` (`LoopbackRecognizer.cs`) | the same loopback into Parakeet | `system` |
| Files | System.Speech, from a decoded file (`FileTranscriber.cs`) | Parakeet, read as fast as it decodes | `mic` |
| Speakers | — | `diarize`: pyannote segmentation and speaker embeddings, clustered (`Diarizer.cs`) | — |

- `Session.cs` holds one session at a time: capture, levels, `pause` and
  `resume` (paused audio is neither transcribed nor recorded), and `stop`.
- `Recorder.cs` writes each source as a WAV part and mixes the parts into the
  AAC `.m4a` Atelier asked for, through Media Foundation.
- `Devices.cs` lists capture devices and dictation languages; `Apps.cs` answers
  `frontmost`, `activate` and `authenticate` (Windows Hello).
- `Protocol.cs` reads commands strictly (anything malformed is an `invalid`
  error, never a crash) and maps Windows failures onto the speech helper's error codes
  (`mic-denied`, `speech-denied`, `mic-busy`, `device-missing`,
  `locale-unsupported`, `no-speech`, `recording-failed`, `model-failed`,
  `failed`).
- `LocalModel.cs` and `LocalRecognizer.cs` run the on-device model;
  `Diarizer.cs` answers `diarize` (see below).

Commands: `hello`, `permissions`, `request`, `devices`, `locales`, `start`,
`pause`, `resume`, `stop`, `transcribe`, `authenticate`, `frontmost`,
`activate`, `recover`, `diarize`. The lid line (`{"type":"lid"}`) is
macOS-only; on Windows, Atelier pauses a meeting recording on Electron's
`powerMonitor` `suspend` instead.

## Permissions

`permissions` maps Windows onto the macOS helper's three answers, and never
prompts:

- `microphone`: Windows' microphone switches (this PC, this user, desktop
  apps), then `AppCapability` `microphone`. `request` asks through
  AppCapability and opens Settings › Privacy › Microphone when Windows can't
  ask in place.
- `speech`: Settings › Privacy › Speech › Online speech recognition, which the
  dictation topic needs.
- `screen`: always `granted`. Loopback capture needs no permission, so
  `started.systemAudio` is true whenever an output device is there.

## On-device or not

System audio and files are transcribed on this PC. Microphone dictation goes
through Microsoft's online speech service, so the helper is honest about it:
`started.onDevice` is false while it transcribes (true for a recording that
only captures audio), and every `locales` item has `onDevice: false`. Atelier's
privacy wording reads these flags, so it never claims on-device dictation on
Windows.

With a `model`, nothing leaves the PC: `started` says `"engine":"local"` and
`"onDevice":true`, and online speech recognition isn't needed.

## The on-device model

`ready` lists `"features":["local-asr","diarize"]`. Everything below is
additive: without `model`, `start` and `transcribe` work exactly as before.

- `start` and `transcribe` take an optional
  `"model":{"encoder","decoder","joiner","tokens","vad"}`, absolute paths to
  NVIDIA's Parakeet TDT 0.6B v3 (int8, through sherpa-onnx; 25 European
  languages, detected by itself) and silero's voice detector. Each path is
  checked (absolute, there, at most 4096 characters); a file that isn't is a
  fatal `model-failed` for the session, so main falls back to the system's
  engine. A `model` that isn't an object is `invalid`.
- With `model` and `transcribe`, every word comes from the model, for both
  sources; WinRT dictation and System.Speech don't start. Capture, levels,
  recording, `pause`/`resume` and device recovery are as without it. The chosen
  `deviceId` is captured (`fallbackDevice` is true only when it isn't there and
  the default is used instead).
- Each source has its own voice detector. A stretch of speech is decoded when
  it ends and printed as a `final` (stretches are cut at 20 s); while it goes
  on, a `partial` of it so far is printed at most once a second, only when the
  decoder is idle. Times run on the session's clock, pauses excluded. A `pause`
  ends the stretch in progress, so its final comes at once.
- One worker thread runs the detectors and the decoder for both sources; the
  capture threads only copy samples. `started` waits for the model to load,
  but capture starts at once and what is said meanwhile is decoded once it's
  ready. On `stop`, the stretches still in progress count, everything is
  decoded, and when nothing came of it at all, the capture's last 30 s are
  decoded whole once (quiet speech the detector missed) before `no-speech`.
- A model that can't load (a damaged file, too little memory) is a fatal
  `model-failed` error: in place of `started`, or as `transcribe`'s error.
- `{"cmd":"diarize","id","path","segmentation","embedding","speakers"?,"threshold"?}`
  is answered with one `{"type":"diarized","id","turns":[{"startMs","endMs","speaker"}]}`,
  speakers numbered 0, 1, 2… as they first speak, or with `"turns":[]` and an
  `"error"`. It runs on its own below-normal thread, one recording at a time,
  beside any session; recordings over 90 minutes are refused.

### Models

Where the model files come from (download, SHA-256, updates) is main's job;
the helper only loads the paths it is given. None of them is in the repo.
Nothing is loaded when the helper starts: the first command with a `model`
loads it (about 1.5 s, roughly 750 MB of memory) and its DLLs, it is kept for
the next one, and dropped 3 minutes after the last one ends
(`ATELIER_SPEECH_IDLE_MS` changes that, for tests). The speaker models are
loaded for each `diarize` and let go after it.

sherpa-onnx is handed model paths as narrow strings, so `app.manifest` makes
UTF-8 the process's code page; a user folder like `C:\Users\Søren` works.

## Building

It needs the .NET 8 SDK and Windows, so it is built in CI (the
`windows-latest` release job), never on a Mac:

```sh
node scripts/build-speech-helper.mjs              # both architectures, for packaging
node scripts/build-speech-helper.mjs --arch=arm64 # or x64: one, quicker
```

`build.mjs` runs `dotnet publish` (self-contained, single file, not trimmed)
into a fresh `build/win-<arch>/` for each architecture: `atelier-speech.exe`
and `sherpa-onnx-c-api.dll` (about 5 MB) beside it. Native libraries stay out
of the single file, which would unpack them into the temp folder on each
build's first run, used or not. Each installer packages its own
architecture's pair (`win-${arch}` in `electron-builder.yml`), and this
machine's (or the one asked for) is copied to `build/` for development.

ONNX Runtime isn't shipped with the helper: Atelier already ships it for its
on-device decision model (onnxruntime-node), and passes that copy's path in
`ATELIER_ONNXRUNTIME` (`helperEnv()` in `src/main/speech/helper.ts`). The
helper loads it by that path before sherpa-onnx, on the first command that
needs a model (`NativeRuntime.cs`), never by a search: some Windows builds
keep an older `onnxruntime.dll` in System32 that sherpa-onnx can't use. Run on
its own, the helper takes the `onnxruntime.dll` in its publish folder. Without
either, or with one older than 1.28, `ready` lists no features and a `model`
answers `model-failed`.

Atelier runs `build/atelier-speech.exe` in development (`speechHelperPath()`
in `src/main/speech/helper.ts`); packaged, it is `resources/atelier-speech.exe`,
with `resources/sherpa-onnx-c-api.dll`. On Linux the helper is unavailable, and Atelier
says so.

## Dependencies

- NAudio.Wasapi 2.2.1 (MIT): WASAPI capture and loopback, Media Foundation.
- System.Speech 8.0.0 (MIT): the desktop recogniser.
- org.k2fsa.sherpa.onnx 2.0.3 (Apache-2.0): Parakeet, silero voice detection
  and speaker diarization through ONNX Runtime, for win-x64 and win-arm64.
  Only its `sherpa-onnx-c-api.dll` ships; the ONNX Runtime is Atelier's
  onnxruntime-node (1.31.1), newer than the 1.28 sherpa-onnx is built against.
