/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Where sherpa-onnx's native code comes from. sherpa-onnx-c-api.dll ships
// beside the helper. ONNX Runtime is the copy Atelier already ships for its
// on-device decision model (onnxruntime-node), named by ATELIER_ONNXRUNTIME:
// the app carries one ONNX Runtime, not two, and nothing is unpacked into the
// temp folder. Neither library loads until a model is first used, when the
// first call into sherpa-onnx comes through Resolve.
//
// ONNX Runtime goes in first, by its full path. sherpa-onnx-c-api.dll links
// to "onnxruntime.dll", and Windows takes a library already loaded under that
// name rather than search for one; a search could find the older copy some
// Windows builds keep in System32, which sherpa-onnx can't use.
using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;

namespace Atelier.Speech;

internal static class NativeRuntime
{
    private const string SherpaLibrary = "sherpa-onnx-c-api";

    /// <summary>
    /// The oldest ONNX Runtime the sherpa-onnx build works with: the one its
    /// package ships, whose C API it was built against (newer ones keep that
    /// API). tests/speech.test.ts holds Atelier's onnxruntime-node to it.
    /// </summary>
    public static readonly Version MinOnnxRuntime = new(1, 28);

    private static readonly object Gate = new();
    private static IntPtr sherpa;

    private static string SherpaPath => Path.Combine(AppContext.BaseDirectory, SherpaLibrary + ".dll");

    /// <summary>Atelier's ONNX Runtime, else one beside the helper (a helper run on its own from its publish folder), else null.</summary>
    private static string? OnnxRuntimePath()
    {
        var given = Environment.GetEnvironmentVariable("ATELIER_ONNXRUNTIME");
        if (!string.IsNullOrEmpty(given)) return Path.IsPathFullyQualified(given) && File.Exists(given) ? given : null;
        var beside = Path.Combine(AppContext.BaseDirectory, "onnxruntime.dll");
        return File.Exists(beside) ? beside : null;
    }

    /// <summary>Why the on-device engine can't run here, or null: file checks and a version read, nothing loaded.</summary>
    private static string? Problem()
    {
        if (!File.Exists(SherpaPath)) return "sherpa-onnx is missing";
        var ort = OnnxRuntimePath();
        if (ort == null) return "ONNX Runtime is missing";
        var info = FileVersionInfo.GetVersionInfo(ort);
        var version = new Version(info.FileMajorPart, info.FileMinorPart);
        return version < MinOnnxRuntime ? $"ONNX Runtime {version} is older than {MinOnnxRuntime}" : null;
    }

    /// <summary>Whether the on-device engine can run here, for `ready`'s features.</summary>
    public static bool Available => Problem() == null;

    /// <summary>
    /// Loads both libraries, once. Call it before making any sherpa-onnx
    /// object: one made without them fails, and then fails again in its
    /// finalizer, which ends the helper. Throws (the callers make it
    /// model-failed, and Atelier falls back to the system's engine).
    /// </summary>
    public static void Load()
    {
        lock (Gate)
        {
            if (sherpa != IntPtr.Zero) return;
            if (Problem() is { } problem) throw new DllNotFoundException(problem);
            NativeLibrary.Load(OnnxRuntimePath()!);
            sherpa = NativeLibrary.Load(SherpaPath);
        }
    }

    /// <summary>Sends the calls into sherpa-onnx (its wrapper's and the helper's own) through Resolve.</summary>
    public static void Register()
    {
        NativeLibrary.SetDllImportResolver(typeof(Program).Assembly, Resolve);
        NativeLibrary.SetDllImportResolver(typeof(SherpaOnnx.OfflineRecognizer).Assembly, Resolve);
    }

    /// <summary>
    /// sherpa-onnx's library, as Load left it. It never hands back to the
    /// default search, which would load sherpa-onnx with whichever ONNX
    /// Runtime Windows finds.
    /// </summary>
    private static IntPtr Resolve(string name, Assembly assembly, DllImportSearchPath? searchPath)
    {
        if (name != SherpaLibrary) return IntPtr.Zero;
        Load();
        return sherpa;
    }
}
