/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier-speech.exe: on-device words, for a session or a file, from the
// Parakeet model (LocalModel). Each source (the microphone, and system audio
// in a meeting) has its own silero voice detector. A stretch of speech is
// decoded when it ends and printed as a final; while it goes on past a
// second, a partial of it so far is printed about once a second, but only
// when the decoder has nothing else to do. Stretches are cut at 20 s.
//
// One worker thread runs the detectors and the decoder for every source, so
// a capture thread only copies samples into its source's ring. Audio that
// arrives while the model is still loading waits (in the ring, or as
// detected speech) and is decoded once it's ready, so no first word is lost.
// Times are sample positions, which run on the session's clock because a
// source's audio pauses with it and is padded where it went missing.
using System.Buffers.Binary;
using System.Diagnostics;
using SherpaOnnx;

namespace Atelier.Speech;

internal sealed class LocalRecognizer : IDisposable
{
    public const int Window = 512; // silero's window: 32 ms
    public const float MinSpeechSeconds = 0.25f;
    public const float MinSilenceSeconds = 0.5f;
    private const int MinSpeechSamples = (int)(MinSpeechSeconds * Pcm.Rate);
    // Each source's last 30 s: the stretch in progress (for partials), and the fallback at the end.
    private const int RingSamples = Pcm.Rate * 30;
    private const int MaxStretch = Pcm.Rate * 20;
    private const int PartialFrom = Pcm.Rate;
    private static readonly long PartialEvery = Stopwatch.Frequency;
    // Live: stretches waiting for the decoder, at most; the oldest go past this (a PC far too slow to keep up).
    private const int MaxBacklog = Pcm.Rate * 90;
    // A file: read no further ahead of the decoder than this, so it is never held whole.
    private const int FileBacklog = Pcm.Rate * 10;
    private const int FileAhead = Pcm.Rate * 2;
    private const int FallbackFrom = Pcm.Rate * 400 / 1000;

    private readonly ModelPaths paths;
    private readonly LocalModel.Lease model;
    private readonly bool live;
    private readonly Source[] sources;
    private readonly Action<bool, int, string, double, double> onText;
    private readonly Action<int>? onBehind;
    private readonly Queue<Speech> finals = new();
    private readonly object signal = new();
    private readonly TaskCompletionSource detectors = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<bool> done = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private long queued;
    private bool woken;
    private int sealing;
    private volatile bool finishing;
    private volatile bool cancelled;
    private volatile bool heard;
    private bool warnedBehind;
    private float[]? scratch;
    private OfflineRecognizer? recognizer;

    private readonly record struct Speech(int Source, long Start, float[] Samples);

    private sealed class Source
    {
        public readonly float[] Ring = new float[RingSamples];
        public readonly float[] Frame = new float[Window];
        public long Written; // samples ever written; under lock(this)
        public long Fed; // samples given to the detector
        public VoiceActivityDetector? Vad;
        public bool Speaking;
        public long SpeechStart;
        public long LastEnd;
        public long NextPartial;
    }

    /// <param name="sourceCount">1 (the microphone, or a file) or 2 (and system audio).</param>
    /// <param name="live">A session: partials, and audio is never held up. A file: no partials, and Push waits for the decoder.</param>
    /// <param name="onText">(partial, source index, text, startMs, endMs), on the worker thread.</param>
    /// <param name="onBehind">a source's stretch was skipped because the decoder fell far behind (once).</param>
    public LocalRecognizer(ModelPaths paths, int sourceCount, bool live, Action<bool, int, string, double, double> onText, Action<int>? onBehind = null)
    {
        this.paths = paths;
        this.live = live;
        this.onText = onText;
        this.onBehind = onBehind;
        sources = new Source[sourceCount];
        for (var i = 0; i < sourceCount; i++) sources[i] = new Source();
        model = LocalModel.Acquire(paths);
        Ready = Task.WhenAll(model.Recognizer, detectors.Task);
        new Thread(Run) { IsBackground = true, Name = "local speech" }.Start();
    }

    /// <summary>Completes once the model and the voice detectors are loaded; throws `model-failed` when they can't be.</summary>
    public Task Ready { get; }

    /// <summary>Whether any words came out (stop reports no-speech otherwise).</summary>
    public bool Heard => heard;

    /// <summary>16 kHz mono 16-bit audio, from a capture thread.</summary>
    public void Push(int source, ReadOnlySpan<byte> pcm16)
    {
        var s = sources[source];
        lock (s)
        {
            var at = (int)(s.Written % RingSamples);
            for (var i = 0; i + 1 < pcm16.Length; i += 2)
            {
                s.Ring[at] = BinaryPrimitives.ReadInt16LittleEndian(pcm16[i..]) / 32768f;
                if (++at == RingSamples) at = 0;
            }
            s.Written += pcm16.Length / 2;
        }
        Wake();
    }

    /// <summary>Silence where a source's audio went missing (a device that came back), so its times keep up with the clock.</summary>
    public void PushSilence(int source, long samples)
    {
        var s = sources[source];
        lock (s)
        {
            var n = (int)Math.Min(samples, RingSamples);
            var at = (int)(s.Written % RingSamples);
            var first = Math.Min(n, RingSamples - at);
            Array.Clear(s.Ring, at, first);
            Array.Clear(s.Ring, 0, n - first);
            s.Written += samples;
        }
        Wake();
    }

    /// <summary>A file's 16 kHz mono samples; waits while the decoder is behind.</summary>
    public void Push(int source, ReadOnlySpan<float> samples)
    {
        var s = sources[source];
        lock (s)
        {
            while (!live && !cancelled && s.Written - s.Fed >= FileAhead) Monitor.Wait(s, 100);
            var at = (int)(s.Written % RingSamples);
            var rest = samples;
            while (rest.Length > 0)
            {
                var n = Math.Min(rest.Length, RingSamples - at);
                rest[..n].CopyTo(s.Ring.AsSpan(at, n));
                rest = rest[n..];
                at = (at + n) % RingSamples;
            }
            s.Written += samples.Length;
        }
        Wake();
    }

    /// <summary>A pause: what was being said is decoded now, rather than joined to what comes after.</summary>
    public void Seal()
    {
        Interlocked.Exchange(ref sealing, 1);
        Wake();
    }

    /// <summary>
    /// The end: detects what is left, decodes every stretch still waiting
    /// (waiting for the model if it is still loading), and, when nothing came
    /// of any of it, decodes each source's capture whole once (its last 30
    /// s). Resolves with Heard.
    /// </summary>
    public Task<bool> FinishAsync()
    {
        finishing = true;
        Wake();
        return done.Task;
    }

    /// <summary>Stops without decoding what is left; resolves once the worker has printed its last line.</summary>
    public Task CancelAsync()
    {
        Dispose();
        return done.Task.ContinueWith(_ => { }, TaskScheduler.Default);
    }

    public void Dispose()
    {
        cancelled = true;
        Wake();
    }

    private void Run()
    {
        try
        {
            try
            {
                foreach (var s in sources) s.Vad = Sherpa.Vad(paths.Vad);
                detectors.TrySetResult();
            }
            catch (Exception ex)
            {
                detectors.TrySetException(ex);
                throw;
            }
            while (!cancelled && !finishing)
            {
                var fed = Detect();
                if (Interlocked.Exchange(ref sealing, 0) == 1) FlushAll();
                if (Recognizer() is { } r && finals.Count > 0)
                {
                    DecodeNext(r);
                    continue;
                }
                if (TryPartial()) continue;
                if (!fed) Sleep(live ? 100 : 20);
            }
            if (!cancelled) End();
            done.TrySetResult(heard);
        }
        catch (Exception ex)
        {
            done.TrySetException(Errors.From(ex));
        }
        finally
        {
            foreach (var s in sources) s.Vad?.Dispose();
            model.Dispose();
        }
    }

    /// <summary>The model once loaded (null while it loads); throws when it failed.</summary>
    private OfflineRecognizer? Recognizer()
    {
        if (recognizer == null && model.Recognizer.IsCompleted) recognizer = model.Recognizer.GetAwaiter().GetResult();
        return recognizer;
    }

    /// <summary>Gives each detector every whole window that has arrived. A file stops once enough is waiting.</summary>
    private bool Detect()
    {
        var fed = false;
        for (var i = 0; i < sources.Length; i++)
        {
            while ((live || queued < FileBacklog) && !cancelled && NextFrame(sources[i]))
            {
                Feed(i);
                fed = true;
            }
        }
        return fed;
    }

    private bool NextFrame(Source s)
    {
        lock (s)
        {
            if (s.Written - s.Fed < Window) return false;
            CopyOut(s, s.Fed, s.Frame);
            s.Fed += Window;
            if (!live) Monitor.PulseAll(s);
            return true;
        }
    }

    private void Feed(int index)
    {
        var s = sources[index];
        var vad = s.Vad!;
        vad.AcceptWaveform(s.Frame);
        if (vad.IsSpeechDetected())
        {
            if (!s.Speaking)
            {
                s.Speaking = true;
                // Where sherpa-onnx starts the stretch: two windows and the shortest speech before this one.
                s.SpeechStart = Math.Max(s.Fed - 2 * Window - MinSpeechSamples, s.LastEnd);
                s.NextPartial = Stopwatch.GetTimestamp() + PartialEvery;
            }
            else if (s.Fed - s.SpeechStart >= MaxStretch)
            {
                // A cut, not an end: Flush ends the stretch at the last sample, and the next one starts right there.
                vad.Flush();
            }
        }
        Collect(index);
    }

    /// <summary>Queues the stretches a detector has finished.</summary>
    private void Collect(int index)
    {
        var s = sources[index];
        var vad = s.Vad!;
        while (!vad.IsEmpty())
        {
            var segment = vad.Front();
            vad.Pop();
            var samples = segment.Samples;
            s.LastEnd = segment.Start + samples.Length;
            if (samples.Length > 0) Queue(new Speech(index, segment.Start, samples));
        }
        s.Speaking = vad.IsSpeechDetected();
    }

    private void Queue(Speech speech)
    {
        finals.Enqueue(speech);
        queued += speech.Samples.Length;
        while (live && queued > MaxBacklog && finals.Count > 1)
        {
            var dropped = finals.Dequeue();
            queued -= dropped.Samples.Length;
            if (warnedBehind) continue;
            warnedBehind = true;
            onBehind?.Invoke(dropped.Source);
        }
    }

    /// <summary>Ends every stretch in progress where the audio is now.</summary>
    private void FlushAll()
    {
        for (var i = 0; i < sources.Length; i++)
        {
            sources[i].Vad!.Flush();
            Collect(i);
        }
    }

    private void DecodeNext(OfflineRecognizer r)
    {
        var speech = finals.Dequeue();
        queued -= speech.Samples.Length;
        Emit(false, speech.Source, Sherpa.Decode(r, speech.Samples), speech.Start, speech.Start + speech.Samples.Length);
    }

    /// <summary>A partial of a stretch still going on, when no final is waiting: at most once a second per source, and never more than a third of the decoder's time.</summary>
    private bool TryPartial()
    {
        if (!live || finals.Count > 0 || Recognizer() is not { } r) return false;
        var now = Stopwatch.GetTimestamp();
        for (var i = 0; i < sources.Length; i++)
        {
            var s = sources[i];
            if (!s.Speaking || s.Fed - s.SpeechStart < PartialFrom || now < s.NextPartial) continue;
            var (from, to) = (s.SpeechStart, s.Fed);
            var audio = Scratch().AsSpan(0, (int)(to - from));
            CopyOut(s, from, audio);
            var text = Sherpa.Decode(r, audio);
            var took = Stopwatch.GetTimestamp() - now;
            s.NextPartial = Stopwatch.GetTimestamp() + Math.Max(PartialEvery, 2 * took);
            if (text.Length > 0) onText(true, i, text, Ms(from), Ms(to));
            return true;
        }
        return false;
    }

    private void End()
    {
        for (var i = 0; i < sources.Length; i++)
        {
            var s = sources[i];
            while (NextFrame(s)) Feed(i);
            lock (s)
            {
                // The last few samples, with silence after them.
                var rest = (int)(s.Written - s.Fed);
                if (rest <= 0) continue;
                CopyOut(s, s.Fed, s.Frame.AsSpan(0, rest));
                Array.Clear(s.Frame, rest, Window - rest);
                s.Fed += Window;
            }
            Feed(i);
        }
        FlushAll();
        // Stopped before the model finished loading: what was heard waits for it.
        var r = Recognizer() ?? (recognizer = model.Recognizer.GetAwaiter().GetResult());
        while (finals.Count > 0 && !cancelled) DecodeNext(r);
        if (heard || cancelled) return;
        // Nothing came of it: the detector may have missed quiet speech, so decode the capture whole, once.
        for (var i = 0; i < sources.Length; i++)
        {
            var s = sources[i];
            var n = (int)Math.Min(s.Written, RingSamples);
            if (n <= FallbackFrom) continue;
            var audio = Scratch().AsSpan(0, n);
            CopyOut(s, s.Written - n, audio);
            Emit(false, i, Sherpa.Decode(r, audio), s.Written - n, s.Written);
        }
    }

    private void Emit(bool partial, int source, string text, long from, long to)
    {
        if (text.Length == 0) return;
        if (!partial) heard = true;
        onText(partial, source, text, Ms(from), Ms(to));
    }

    /// <summary>Copies a source's samples from `from` on; any the ring no longer holds (the worker fell 30 s behind) read as silence.</summary>
    private static void CopyOut(Source s, long from, Span<float> into)
    {
        lock (s)
        {
            var skip = (int)Math.Clamp(s.Written - RingSamples - from, 0, into.Length);
            into[..skip].Clear();
            var at = (int)((from + skip) % RingSamples);
            var rest = into[skip..];
            while (rest.Length > 0)
            {
                var n = Math.Min(rest.Length, RingSamples - at);
                s.Ring.AsSpan(at, n).CopyTo(rest);
                rest = rest[n..];
                at = 0;
            }
        }
    }

    /// <summary>One buffer for partials and the fallback, made the first time either needs it.</summary>
    private float[] Scratch() => scratch ??= new float[RingSamples];

    private static double Ms(long samples) => samples * 1000.0 / Pcm.Rate;

    private void Wake()
    {
        lock (signal)
        {
            woken = true;
            Monitor.Pulse(signal);
        }
    }

    private void Sleep(int ms)
    {
        lock (signal)
        {
            if (!woken) Monitor.Wait(signal, ms);
            woken = false;
        }
    }
}
