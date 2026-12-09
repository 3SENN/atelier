/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, desktopCapturer, net, shell, systemPreferences } from 'electron'
import {
  LOCAL_MODEL_IDS,
  NO_SECOND_LOCALE,
  PRIVACY_PANES,
  WINDOWS_PRIVACY_PANES,
  SpeechError,
  encodeSpeechError,
  samePermissions,
  transcriptionReady,
  type SpeechBroker,
  type SpeechPermissions,
  type SpeechPurpose,
  type SpeechServices,
  type SpeechSession,
} from '@shared/speech'
import type { AppContext } from '../features/types'
import { pathSize } from '../coreStorage'
import { captureSpeechExit } from '../diagnostics/capture'
import { mainT } from '../i18n/mainT'
import { log } from '../log'
import { registerResetStep } from '../reset'
import { registerStorageCategory } from '../storage'
import { appRoot } from '../resources'
import { calendarSource, desktopCallsSupported } from '../meetings/capture'
import { createSpeechBroker, type SpeechBrokerHost } from './broker'
import { createSmokeSpeechHelper, smokeSpeechPermissions } from './fake'
import { fakeM4a } from './fakeAudio'
import { HelperLink, speechHelperPath } from './helper'
import { createMicTest } from './micTest'
import { ModelManager } from './models'
import { createScreenAccess, screenPromptFile, setScreenAccess } from './screenAccess'

// The speech domain's entry point: the protocol v2 broker over
// the atelier-speech helper (the scripted fake under ATELIER_SMOKE, so the smoke
// run never records or prompts), the permission report that drives the
// getting-started signal, and the speech and transcription services.

export interface SpeechSetup {
  broker: SpeechBroker
  services: SpeechServices
  dispose(): void
}

/** Purposes whose events the chrome draws itself: dictation, the level test and the meeting live row. */
const CHROME_PURPOSES: ReadonlySet<SpeechPurpose> = new Set(['dictation', 'level-test', 'meeting'])

/** Defaults for Reset on Settings › Transcription: the mic, sensitivities and languages. */
export const CAPTURE_DEFAULTS = { mic: 'built-in', micSensitivity: 1, systemSensitivity: 1, locale: null, secondaryLocale: NO_SECOND_LOCALE } as const

/** IPC only carries an error's message, so a SpeechError crosses tagged with its code (decodeSpeechError reads it). */
function tagged<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const wrap = (err: unknown): never => {
    throw err instanceof SpeechError ? new Error(encodeSpeechError(err)) : err
  }
  return (...args: A): R => {
    try {
      const out = fn(...args)
      return (out instanceof Promise ? out.catch(wrap) : out) as R
    } catch (err) {
      return wrap(err)
    }
  }
}

function createLink(ctx: AppContext): HelperLink {
  const link = ctx.smoke
    ? new HelperLink({ path: 'atelier-speech (smoke)', assumeExists: true, spawn: createSmokeSpeechHelper(fakeM4a), handshakeMs: 2_000 })
    : new HelperLink({ path: speechHelperPath({ platform: process.platform, packaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: appRoot() }) })
  // DG-02: every helper exit goes to the diagnostics log, flagged when Atelier didn't ask for it.
  link.on('exit', (code, expected) => captureSpeechExit(code, expected))
  return link
}

/** Main's own Screen Recording check (it never prompts). */
function mainScreenGranted(): boolean {
  try {
    return systemPreferences.getMediaAccessStatus('screen') === 'granted'
  } catch {
    return false
  }
}

export function setupSpeech(ctx: AppContext): SpeechSetup {
  const dir = join(ctx.dataDir, 'speech')
  const screenPrompt = screenPromptFile(join(dir, 'screen-access.json'))
  const platform = ctx.smoke ? 'darwin' : process.platform
  // MV-19, MV-20: Atelier's own models. Constructing it reads nothing; files are looked at when a session or Settings asks.
  const models = new ModelManager({
    dir: join(ctx.dataDir, 'speech-models'),
    fetch: (url, init) => net.fetch(url, { headers: init.headers, signal: init.signal }),
    onChange: (model) => ctx.broadcast({ type: 'speech-model', model }),
  })
  const broker: SpeechBrokerHost = createSpeechBroker({
    link: createLink(ctx),
    platform,
    settings: () => ctx.settings.get().transcription,
    screenPrompt,
    preferredLanguages: () => (ctx.smoke ? [] : app.getPreferredSystemLanguages()),
    models,
  })
  const screen = createScreenAccess({
    platform,
    // The smoke run's fake helper decides for both, so the real Mac's grant never shows through.
    mainGranted: () => (ctx.smoke ? smokeSpeechPermissions.current.screen === 'granted' : mainScreenGranted()),
    helperScreen: async () => (await broker.permissions()).screen,
    requestScreen: async () => {
      try {
        return (await broker.request('screen')).screen
      } catch (err) {
        // No helper (a build without it): a first capture is what makes macOS ask.
        if (!ctx.smoke) await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => undefined)
        throw err
      }
    },
    prompt: screenPrompt,
    relaunch: () => {
      if (ctx.smoke) return
      // A normal quit (not app.exit), so tabs, history and a running meeting are saved on the way.
      app.relaunch()
      app.quit()
    },
  })
  setScreenAccess(screen)
  const test = createMicTest({
    broker,
    dir,
    systemAudio: async () => (await broker.permissions()).screen === 'granted',
  })
  const dictations = new Map<string, SpeechSession>()

  // The report reaches the chrome when it changes; microphone plus speech is the getting-started signal.
  let reported: SpeechPermissions | null = null
  const offPermissions = broker.onPermissions((p) => {
    if (!samePermissions(reported, p)) {
      reported = p
      ctx.broadcast({ type: 'speech-permissions', permissions: p })
    }
    if (transcriptionReady(p)) ctx.signal('transcription-ready')
  })
  const offStatus = broker.onStatus((status) => ctx.broadcast({ type: 'speech-status', status }))
  const offSessions = broker.onSession((session) => {
    if (!CHROME_PURPOSES.has(session.purpose)) return
    session.on((event) => ctx.broadcast({ type: 'speech-session', id: session.id, purpose: session.purpose, event }))
  })
  const offLines = broker.onLine((line) => {
    if (line.type === 'error' && !line.session) log.warn('speech', 'helper error', { code: line.code })
    // Transcription engine: which of Apple's engines listened, for diagnostics.
    if (line.type === 'started') log.info('speech', 'session started', { mode: line.mode, engine: line.engine ?? 'recognizer', onDevice: line.onDevice })
  })
  // Transcription engine: model progress reaches Settings › Transcription.
  const offAssets = broker.onAssets((assets) => {
    ctx.broadcast({ type: 'speech-assets', assets })
    if (assets.state === 'failed') log.warn('speech', 'language model install failed', { locale: assets.locale })
  })

  // The downloaded models show in Settings › Your data, and Reset Atelier deletes them.
  const modelsDir = join(ctx.dataDir, 'speech-models')
  const removeModels = async (): Promise<void> => {
    for (const id of LOCAL_MODEL_IDS) await models.remove(id)
    const tr = ctx.settings.get().transcription
    if (tr.engine === 'local' || tr.speakers) ctx.settings.update({ transcription: { engine: 'system', speakers: false } })
  }
  const offStorage = registerStorageCategory({
    id: 'speech-models',
    label: mainT('speech.storage.models'),
    order: 65,
    measure: () => pathSize(modelsDir),
    clear: { label: mainT('speech.storage.modelsClear'), run: removeModels },
  })
  const offReset = registerResetStep({
    id: 'speech-models',
    order: 55,
    label: mainT('speech.storage.models'),
    run: async ({ dryRun }) => {
      if (!existsSync(modelsDir)) return { removed: [] }
      if (!dryRun) await removeModels()
      return { removed: [modelsDir] }
    },
  })

  const services: SpeechServices = {
    speech: {
      status: () => broker.status(),
      permissions: tagged(() => broker.permissions()),
      request: tagged((kind) => broker.request(kind)),
      openPrivacySettings: (kind) => {
        // The smoke run never leaves Atelier.
        if (ctx.smoke) return
        const pane = process.platform === 'darwin' ? PRIVACY_PANES[kind] : process.platform === 'win32' ? WINDOWS_PRIVACY_PANES[kind] : null
        if (pane) void shell.openExternal(pane)
      },
      screenAccess: () => screen.status(),
      requestScreen: () => screen.request(),
      relaunch: () => screen.relaunch(),
      devices: tagged(() => broker.devices()),
      locales: tagged(() => broker.locales()),
      startDictation: tagged(async () => {
        const session = await broker.begin({ purpose: 'dictation', mode: 'dictation', levels: true })
        dictations.set(session.id, session)
        session.on((e) => {
          if (e.type === 'stopped' || (e.type === 'error' && e.fatal)) dictations.delete(session.id)
        })
        return session.id
      }),
      stop: tagged(async (sessionId) => {
        const session = dictations.get(sessionId)
        if (!session) return
        dictations.delete(sessionId)
        await session.stop()
      }),
      cancel: (sessionId) => {
        dictations.get(sessionId)?.cancel()
        dictations.delete(sessionId)
      },
      // Lane F1 replaces this with the voice key's cleanDictation.
      tidy: async (text) => text,
    },
    transcription: {
      testStart: tagged(async () => {
        await test.start()
      }),
      testStop: tagged(() => test.stop()),
      testInfo: () => test.info(),
      testDelete: () => {
        if (test.running()) return
        test.remove()
      },
      resetCapture: () => {
        ctx.settings.update({ transcription: { ...CAPTURE_DEFAULTS } })
      },
      calendarAvailable: () => calendarSource() !== null,
      desktopCalls: () => ({ supported: desktopCallsSupported() }),
      assets: tagged(() => broker.assets()),
      prepareAssets: tagged(() => broker.assets({ install: true })),
      localEngine: async () => {
        const features = await broker.features()
        return {
          supported: features.has('local-asr'),
          diarize: features.has('diarize'),
          models: await Promise.all(LOCAL_MODEL_IDS.map((id) => models.status(id))),
        }
      },
      downloadModel: async (id) => {
        // Under smoke nothing leaves the machine.
        if (ctx.smoke) throw new Error('Downloads are off in the smoke run.')
        await models.download(id)
        // A cancel ends it too, without an error.
        if ((await models.status(id)).state === 'ready') log.info('speech', 'model downloaded', { id })
      },
      cancelModel: (id) => models.cancel(id),
      removeModel: async (id) => {
        await models.remove(id)
        // Without the model the setting would only fall back each time: it goes back too.
        if (id === 'speech' && ctx.settings.get().transcription.engine === 'local') ctx.settings.update({ transcription: { engine: 'system' } })
        if (id === 'speakers' && ctx.settings.get().transcription.speakers) ctx.settings.update({ transcription: { speakers: false } })
      },
    },
  }

  return {
    broker,
    services,
    dispose: () => {
      setScreenAccess(null)
      offPermissions()
      offStatus()
      offSessions()
      offLines()
      offAssets()
      for (const session of dictations.values()) session.cancel()
      dictations.clear()
      // A download in flight stops; its .part files resume next time.
      for (const id of LOCAL_MODEL_IDS) models.cancel(id)
      offStorage()
      offReset()
      test.dispose()
      broker.dispose()
    },
  }
}
