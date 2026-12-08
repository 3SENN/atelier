/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier-speech.exe: `diarize`, who spoke when in a finished recording, on
// this PC: sherpa-onnx's offline speaker diarization (pyannote segmentation,
// a speaker embedding for each stretch, clustered into speakers, to a known
// count when Atelier gives one). It runs on its own thread, below normal
// priority, one recording at a time, so commands and a running session carry
// on meanwhile; the thread ends when there is nothing left to do. Each
// command is answered with exactly one `diarized` line.
using NAudio.Wave;
using SherpaOnnx;

namespace Atelier.Speech;

internal static class Diarizer
{
    // 90 minutes of 16 kHz floats is 345 MB; anything longer is refused rather than held.
    private static readonly TimeSpan MaxDuration = TimeSpan.FromMinutes(90);
    private const int MaxSamples = 90 * 60 * Pcm.Rate;

    private static readonly object Gate = new();
    private static readonly Queue<DiarizeCommand> Jobs = new();
    private static bool running;

    public static void Enqueue(DiarizeCommand job)
    {
        lock (Gate)
        {
            Jobs.Enqueue(job);
            if (running) return;
            running = true;
        }
        new Thread(Run) { IsBackground = true, Priority = ThreadPriority.BelowNormal, Name = "diarize" }.Start();
    }

    /// <summary>The answer to a diarize command that couldn't be done.</summary>
    public static object Failed(string id, string error) => new { type = "diarized", id, turns = Array.Empty<object>(), error };

    private static void Run()
    {
        while (true)
        {
            DiarizeCommand job;
            lock (Gate)
            {
                if (Jobs.Count == 0)
                {
                    running = false;
                    return;
                }
                job = Jobs.Dequeue();
            }
            Out.Emit(Answer(job));
            // Hand the recording's samples (up to 345 MB) back now, not at some later collection.
            GC.Collect();
        }
    }

    private static object Answer(DiarizeCommand job)
    {
        try
        {
            NativeRuntime.Load();
            var samples = Read(job.Path);
            using var diarization = new OfflineSpeakerDiarization(Config(job));
            if (!Sherpa.Created(diarization)) return Failed(job.Id, "The speaker models could not be loaded. Their files may be damaged.");
            return new { type = "diarized", id = job.Id, turns = Turns(diarization.Process(samples)) };
        }
        catch (Exception ex)
        {
            return Failed(job.Id, ex is HelperException ? ex.Message : $"Speakers could not be told apart ({ex.Message}).");
        }
    }

    private static OfflineSpeakerDiarizationConfig Config(DiarizeCommand job)
    {
        // ONNX Runtime's own threads run at normal priority; one runs everything on this below-normal thread.
        var config = new OfflineSpeakerDiarizationConfig();
        config.Segmentation.Pyannote.Model = job.Segmentation;
        config.Segmentation.NumThreads = 1;
        config.Segmentation.Provider = "cpu";
        config.Segmentation.Debug = 0;
        config.Embedding.Model = job.Embedding;
        config.Embedding.NumThreads = 1;
        config.Embedding.Provider = "cpu";
        config.Embedding.Debug = 0;
        // A known count when Atelier has one; otherwise speakers split where embeddings differ by the threshold.
        config.Clustering.NumClusters = job.Speakers ?? -1;
        config.Clustering.Threshold = (float)job.Threshold;
        config.MinDurationOn = 0.3f;
        config.MinDurationOff = 0.5f;
        return config;
    }

    /// <summary>Turns in time order, speakers numbered 0, 1, 2… as they first speak.</summary>
    private static List<object> Turns(OfflineSpeakerDiarizationSegment[] segments)
    {
        var numbers = new Dictionary<int, int>();
        var turns = new List<object>(segments.Length);
        foreach (var s in segments.OrderBy(s => s.Start))
        {
            if (!numbers.TryGetValue(s.Speaker, out var speaker)) numbers[s.Speaker] = speaker = numbers.Count;
            var start = Math.Round(Math.Max(0, s.Start) * 1000);
            turns.Add(new { startMs = start, endMs = Math.Max(start, Math.Round(s.End * 1000)), speaker });
        }
        return turns;
    }

    /// <summary>
    /// The whole recording as 16 kHz mono samples, decoded straight into one
    /// array sized from its length. Silence fills any of it the estimate
    /// overshoots, which the diarization skips like any silence.
    /// </summary>
    private static float[] Read(string path)
    {
        using var reader = new MediaFoundationReader(path);
        if (reader.TotalTime > MaxDuration) throw TooLong();
        var samples = FileTranscriber.Open(reader);
        var buffer = new float[(int)Math.Min(MaxSamples, (long)(reader.TotalTime.TotalSeconds * Pcm.Rate) + 2 * Pcm.Rate)];
        var filled = 0;
        while (true)
        {
            if (filled == buffer.Length)
            {
                // The estimate fell short (a file that misreports its length).
                if (buffer.Length >= MaxSamples) throw TooLong();
                Array.Resize(ref buffer, (int)Math.Min(MaxSamples, buffer.Length + (long)buffer.Length / 2 + Pcm.Rate));
            }
            var read = samples.Read(buffer, filled, Math.Min(buffer.Length - filled, Pcm.Rate));
            if (read <= 0) break;
            filled += read;
        }
        if (filled == 0) throw new HelperException("invalid", "The recording has no audio.", fatal: false);
        return buffer;
    }

    private static HelperException TooLong() => new("invalid", "The recording is too long to tell speakers apart (over 90 minutes).", fatal: false);
}
