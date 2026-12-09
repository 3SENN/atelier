/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { app as electronApp, net, utilityProcess } from 'electron'
import { chooseTtsVoice, guessLanguage, TTS_LANGUAGES, ttsLanguageFor, ttsVoiceName, type TtsLanguage, type TtsLanguageStatus, type TtsServices, type TtsStatus } from '@shared/tts'
import { onnxRuntimeHere } from '../decisions/device'
import { MiniInstaller } from '../decisions/deviceMini'
import { pathSize } from '../coreStorage'
import type { Feature } from '../features/types'
import { mainLanguage, mainT } from '../i18n/mainT'
import { log } from '../log'
import { registerResetStep } from '../reset'
import { onResourceChange, shouldRelease } from '../resourceSaver'
import { registerStorageCategory } from '../storage'
import { TtsDevice, ttsDir } from './device'
import { TTS_MANIFESTS } from './manifest'
import { TTS_SPEED_NEED, TtsChecker, ttsDownloadError, ttsMachine, ttsSupport } from './support'

// The Atelier voice, main side (ST-16, RD-06): each language's optional download (Settings › Voice), the helper that
// reads aloud with it (device.ts), and Services.tts for the windows that play it. ATELIER_VOICE_MODELS uses a folder
// as it is, with a subfolder per language (en/, nl/): in smoke runs too, so read-aloud can be checked there.
// Guardrails (support.ts, ST-16a): a computer that can't run the voice is offered no download, and says why; a
// language this computer is too slow for is removed after its check, and the system voice reads it.

export function createTtsFeature(): Feature {
  const stops: (() => void)[] = []
  return {
    name: 'tts',
    app(app) {
      const threads = os.availableParallelism()
      const unsupported = ttsSupport({
        platform: process.platform,
        arch: process.arch,
        runtime: onnxRuntimeHere(),
        translated: electronApp.runningUnderARM64Translation,
        memory: os.totalmem(),
        threads,
      })
      if (unsupported) log.info('tts', 'The Atelier voice is not offered on this computer', { ...unsupported })
      const external = process.env.ATELIER_VOICE_MODELS
      const installers = {} as Record<TtsLanguage, MiniInstaller>
      const checker = new TtsChecker({
        file: join(app.dataDir, 'voice-checks.json'),
        machine: ttsMachine(),
        version: TTS_MANIFESTS.en.version,
        threads,
        measure: (language, n) => {
          const dir = installers[language].dir()
          return dir ? device.check(language, dir, n) : Promise.reject(new Error(`The ${language} voice is not downloaded.`))
        },
        // Too slow here: the download goes (a folder set from outside stays), and the system voice reads the language.
        onSlow: (language, verdict) => {
          log.info('tts', 'This computer is too slow for the Atelier voice: its download was removed', { language, speed: verdict.speed, need: TTS_SPEED_NEED })
          installers[language].remove()
        },
      })
      const device = new TtsDevice({
        dirs: () => Object.fromEntries(TTS_LANGUAGES.map((l) => [l, unsupported ? null : installers[l].dir()])) as Record<TtsLanguage, string | null>,
        threads: (language) => checker.threads(language),
        spawner: (dirs) => utilityProcess.fork(join(__dirname, 'ttsHelper.js'), TTS_LANGUAGES.map((l) => dirs[l] ?? ''), { serviceName: 'Atelier voice', stdio: 'ignore' }),
      })
      for (const language of TTS_LANGUAGES) {
        installers[language] = new MiniInstaller({
          dir: external ? join(external, language) : join(app.dataDir, `voice-${language}`),
          manifest: TTS_MANIFESTS[language],
          needsServer: false,
          installed: ttsDir,
          external: Boolean(external) || app.smoke || unsupported !== null,
          // net.fetch: the system's proxy settings, like Atelier's other downloads.
          download: async (url, init) => {
            const res = await net.fetch(url, { signal: init.signal, headers: init.headers })
            return { status: res.status, body: res.body as AsyncIterable<Uint8Array> | null }
          },
          release: () => device.restart(),
        })
      }
      stops.push(() => {
        for (const l of TTS_LANGUAGES) installers[l].cancel()
        device.dispose()
      })
      // The downloaded voices show in Settings › Your data, and Reset Atelier deletes them with this computer's
      // speed checks. A folder set from outside (ATELIER_VOICE_MODELS) is never Atelier's to remove.
      const checksFile = join(app.dataDir, 'voice-checks.json')
      const ownFolders = (): string[] => (external ? [] : TTS_LANGUAGES.flatMap((l) => [join(app.dataDir, `voice-${l}`), join(app.dataDir, `voice-${l}.partial`)]))
      const removeVoices = async (): Promise<void> => {
        for (const l of TTS_LANGUAGES) installers[l].remove()
      }
      stops.push(
        registerStorageCategory({
          id: 'tts-voices',
          label: mainT('tts.storage.voices'),
          order: 66,
          measure: async () => (await Promise.all(ownFolders().map((f) => pathSize(f)))).reduce((sum, n) => sum + n, 0),
          clear: { label: mainT('tts.storage.voicesClear'), run: removeVoices },
        }),
        registerResetStep({
          id: 'tts-voices',
          order: 56,
          label: mainT('tts.storage.voices'),
          run: async ({ dryRun }) => {
            const removed = [...ownFolders(), checksFile].filter((p) => existsSync(p))
            if (!dryRun) {
              await removeVoices()
              checker.clear()
            }
            return { removed }
          },
        }),
      )
      // A voice an Atelier update made out of date is never run again: it goes a minute after start, not at it. A
      // language downloaded but not checked on this computer (the check was cut short, the data folder moved) is
      // checked then too.
      const tidy = setTimeout(() => {
        for (const l of TTS_LANGUAGES) {
          const freed = installers[l].tidy()
          if (freed > 0) log.info('tts', 'An outdated Atelier voice was removed', { language: l, megabytes: Math.round(freed / 1e6) })
        }
        for (const l of TTS_LANGUAGES) if (!unsupported && installers[l].dir() && !checker.verdict(l)) void checker.check(l)
      }, 60_000)
      tidy.unref?.()
      stops.push(() => clearTimeout(tidy))
      // Critically short of memory: the helper and its models go when nothing is being read.
      stops.push(
        onResourceChange((state) => {
          const all = app.settings.get()
          if (shouldRelease(state, { memorySaver: all.memorySaver, energySaver: all.energySaver }) && device.releaseIdle()) log.info('tts', 'The Atelier voice was let go: memory is short')
        }),
      )

      const languageStatus = (language: TtsLanguage): TtsLanguageStatus => {
        const s = installers[language].status()
        if (s.state === 'downloading') return s
        if (checker.checking(language)) return { state: 'checking' }
        const verdict = checker.verdict(language)
        if (verdict && !verdict.ok) {
          const total = TTS_MANIFESTS[language].model.reduce((sum, f) => sum + f.size, 0)
          return { state: 'slow', speed: verdict.speed, need: TTS_SPEED_NEED, total }
        }
        return s.state === 'failed' ? { ...s, error: ttsDownloadError(s.error) } : s
      }
      const status = (): TtsStatus => ({
        unsupported,
        languages: Object.fromEntries(TTS_LANGUAGES.map((l) => [l, languageStatus(l)])) as TtsStatus['languages'],
        version: TTS_MANIFESTS.en.version,
      })
      // A language that is downloaded and not too slow here (unchecked counts: its check is on the way).
      const usable = (language: TtsLanguage): boolean => installers[language].dir() !== null && checker.verdict(language)?.ok !== false
      const services: TtsServices['tts'] = {
        status: async () => status(),
        install: async (language) => {
          if (unsupported) return status()
          // Downloaded again (Try again, after a check this computer didn't pass): checked again.
          checker.forget(language)
          void installers[language].install().then(() => {
            const ended = installers[language].status()
            const state = ended.state
            log.info('tts', 'Atelier voice download ended', { language, status: state, ...(ended.state === 'failed' ? { error: ended.error } : {}) })
            if (state === 'ready') void checker.check(language)
          })
          return status()
        },
        cancel: async (language) => {
          installers[language].cancel()
          return status()
        },
        remove: async (language) => {
          installers[language].remove()
          return status()
        },
        start: async (text, voice, lang, rate) => {
          // A reply says no language: a guess from its words, else the app's.
          const tag = lang || guessLanguage(text, mainLanguage().language)
          const language = ttsLanguageFor(tag)
          if (unsupported) return { unavailable: 'device', lang: tag, language }
          if (!device.available()) return { unavailable: 'runtime', lang: tag, language }
          const choice = chooseTtsVoice(voice, tag, usable)
          if (choice.kind === 'missing' && checker.verdict(choice.language)?.ok === false) return { unavailable: 'slow', lang: tag, language }
          if (choice.kind !== 'atelier') return { unavailable: choice.kind, lang: tag, language }
          const id = device.start(text, choice.voice.language, choice.voice.id, rate)
          return { id, voice: ttsVoiceName(choice.voice) }
        },
        read: (id) => device.read(id),
        stop: async (id) => device.stop(id),
      }
      return { tts: services }
    },
    dispose() {
      for (const stop of stops.splice(0)) stop()
    },
  }
}
