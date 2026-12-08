/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier-speech.exe: the on-device model, NVIDIA's Parakeet TDT 0.6B v3 run
// through sherpa-onnx. Nothing of it exists until a session or a file asks
// for it: the first `start` or `transcribe` with a `model` loads it (off the
// calling thread), the next one finds it ready, and it is dropped three
// minutes after the last one ends (ATELIER_SPEECH_IDLE_MS changes that, for
// tests). sherpa-onnx's own DLLs load with it.
using System.Reflection;
using System.Runtime.InteropServices;
using SherpaOnnx;

namespace Atelier.Speech;

internal static class LocalModel
{
    private static readonly object Gate = new();
    private static readonly int IdleMs = ReadIdleMs();
    private static Entry? current;
    private static Timer? idle;

    /// <summary>Decoder threads: half the cores, one to four.</summary>
    public static int Threads => Math.Clamp(Environment.ProcessorCount / 2, 1, 4);

    internal sealed class Entry(ModelPaths paths, Task<OfflineRecognizer> loading)
    {
        public ModelPaths Paths { get; } = paths;
        public Task<OfflineRecognizer> Loading { get; } = loading;
        public int Users;
    }

    /// <summary>One user's hold on the model; disposing it lets the model go once nobody holds it.</summary>
    public sealed class Lease : IDisposable
    {
        private Entry? entry;

        internal Lease(Entry entry) => this.entry = entry;

        /// <summary>The recognizer once loaded; faults with `model-failed` when it can't be.</summary>
        public Task<OfflineRecognizer> Recognizer => entry?.Loading ?? throw new ObjectDisposedException(nameof(Lease));

        public void Dispose()
        {
            var e = Interlocked.Exchange(ref entry, null);
            if (e != null) Return(e);
        }
    }

    /// <summary>Holds the model for a session or a file, starting its load if it isn't loaded.</summary>
    public static Lease Acquire(ModelPaths paths)
    {
        lock (Gate)
        {
            idle?.Dispose();
            idle = null;
            if (current != null && (current.Paths != paths || current.Loading.IsFaulted))
            {
                // Other files (an update), or a load that failed: start over. One in use goes when its last user does.
                var old = current;
                current = null;
                if (old.Users == 0) Unload(old);
            }
            current ??= new Entry(paths, Task.Run(() => Load(paths)));
            current.Users++;
            return new Lease(current);
        }
    }

    private static void Return(Entry entry)
    {
        lock (Gate)
        {
            if (--entry.Users > 0) return;
            if (entry != current)
            {
                Unload(entry);
                return;
            }
            if (entry.Loading.IsFaulted)
            {
                current = null;
                return;
            }
            // Kept for the next session; one timer, only while a model is loaded and unused.
            idle?.Dispose();
            idle = new Timer(_ => Expire(entry), null, IdleMs, Timeout.Infinite);
        }
    }

    private static void Expire(Entry entry)
    {
        lock (Gate)
        {
            if (entry != current || entry.Users > 0) return;
            current = null;
            idle?.Dispose();
            idle = null;
            Unload(entry);
        }
    }

    /// <summary>Frees the model's memory (about 700 MB), once its load has finished, and what the sessions left behind.</summary>
    private static void Unload(Entry entry) => entry.Loading.ContinueWith(t =>
    {
        if (t.IsCompletedSuccessfully) t.Result.Dispose();
        GC.Collect();
    }, TaskScheduler.Default);

    private static OfflineRecognizer Load(ModelPaths paths)
    {
        var config = new OfflineRecognizerConfig();
        config.ModelConfig.Transducer.Encoder = paths.Encoder;
        config.ModelConfig.Transducer.Decoder = paths.Decoder;
        config.ModelConfig.Transducer.Joiner = paths.Joiner;
        config.ModelConfig.Tokens = paths.Tokens;
        // Parakeet is a NeMo TDT transducer; sherpa-onnx reads its features (128 mel bins) from the model itself.
        config.ModelConfig.ModelType = "nemo_transducer";
        config.ModelConfig.NumThreads = Threads;
        config.ModelConfig.Provider = CpuProvider();
        config.ModelConfig.Debug = 0;
        config.DecodingMethod = "greedy_search";
        OfflineRecognizer recognizer;
        try
        {
            NativeRuntime.Load();
            recognizer = new OfflineRecognizer(config);
        }
        catch (Exception ex)
        {
            // Its DLLs missing or refused (DllNotFoundException, BadImageFormatException).
            throw new HelperException("model-failed", $"The speech model could not be loaded ({ex.Message}).");
        }
        if (Sherpa.Created(recognizer)) return recognizer;
        recognizer.Dispose();
        throw new HelperException("model-failed", "The speech model could not be loaded. Its files may be damaged, or this PC is short of memory.");
    }

    private const string ArenaOff = "EnableCpuMemArena=0\n";

    [DllImport("kernel32.dll")]
    private static extern uint GetACP();

    /// <summary>
    /// The CPU, with ONNX Runtime's memory arena off. The arena keeps the most
    /// memory any decode ever needed (over a long session, about 550 MB on
    /// top of the model's 700); without it, decoding is about 10% slower.
    /// sherpa-onnx takes the setting from a file named after "cpu:", reads it
    /// through a narrow path and exits when it can't open it, so the file is
    /// written first, and used only where its path arrives intact.
    /// </summary>
    private static string CpuProvider()
    {
        try
        {
            var path = Path.Combine(Path.GetTempPath(), "atelier-speech-onnxruntime.cfg");
            if (!System.Text.Ascii.IsValid(path) && GetACP() != 65001) return "cpu";
            if (!File.Exists(path) || File.ReadAllText(path) != ArenaOff) File.WriteAllText(path, ArenaOff);
            return File.Exists(path) ? $"cpu:{path}" : "cpu";
        }
        catch
        {
            // Unwritable temp folder: the arena stays on.
            return "cpu";
        }
    }

    private static int ReadIdleMs() =>
        int.TryParse(Environment.GetEnvironmentVariable("ATELIER_SPEECH_IDLE_MS"), out var ms) && ms is >= 100 and <= 86_400_000 ? ms : 180_000;
}

/// <summary>The few things sherpa-onnx's C# wrapper doesn't do for us.</summary>
internal static class Sherpa
{
    // The wrapper's own entry point, taking a span: no copy of the audio for each decode.
    [DllImport("sherpa-onnx-c-api", EntryPoint = "SherpaOnnxAcceptWaveformOffline")]
    private static extern void AcceptWaveformOffline(IntPtr stream, int sampleRate, ref float samples, int n);

    /// <summary>
    /// Whether the native object exists. The wrapper keeps whatever the C API
    /// returned, and that is null when a file is missing or damaged or memory
    /// ran out; using it would crash the helper.
    /// </summary>
    public static bool Created(object wrapper) =>
        wrapper.GetType().GetField("_handle", BindingFlags.NonPublic | BindingFlags.Instance)?.GetValue(wrapper) is not HandleRef h || h.Handle != IntPtr.Zero;

    /// <summary>The words in 16 kHz mono samples, trimmed; empty when there are none.</summary>
    public static string Decode(OfflineRecognizer recognizer, ReadOnlySpan<float> samples)
    {
        if (samples.IsEmpty) return "";
        using var stream = recognizer.CreateStream();
        AcceptWaveformOffline(stream.Handle, Pcm.Rate, ref MemoryMarshal.GetReference(samples), samples.Length);
        recognizer.Decode(stream);
        return stream.Result.Text?.Trim() ?? "";
    }

    /// <summary>
    /// A silero voice detector. A stretch of speech ends after half a second
    /// of silence (a shorter pause, a comma, doesn't split a sentence), and
    /// past 15 s it ends at the next short pause.
    /// </summary>
    public static VoiceActivityDetector Vad(string model)
    {
        var config = new VadModelConfig();
        config.SileroVad.Model = model;
        config.SileroVad.Threshold = 0.5f;
        config.SileroVad.MinSilenceDuration = LocalRecognizer.MinSilenceSeconds;
        config.SileroVad.MinSpeechDuration = LocalRecognizer.MinSpeechSeconds;
        config.SileroVad.WindowSize = LocalRecognizer.Window;
        config.SileroVad.MaxSpeechDuration = 15;
        config.SampleRate = Pcm.Rate;
        config.NumThreads = 1;
        config.Provider = "cpu";
        config.Debug = 0;
        VoiceActivityDetector vad;
        try
        {
            NativeRuntime.Load();
            vad = new VoiceActivityDetector(config, 24);
        }
        catch (Exception ex)
        {
            throw new HelperException("model-failed", $"The voice detector could not be loaded ({ex.Message}).");
        }
        if (Created(vad)) return vad;
        vad.Dispose();
        throw new HelperException("model-failed", "The voice detector could not be loaded. Its file may be damaged.");
    }
}
