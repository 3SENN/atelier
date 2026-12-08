/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Settings › Transcription › Engine (MV-19, MV-20): Atelier's own speech
// model, on this computer, instead of the system's recognizer (Windows'
// dictation goes through Microsoft's online service), and telling speakers
// apart after a meeting. Shown only where the helper can run the models;
// each model downloads when you ask, with its size up front.
import { useEffect, useState, type ReactElement } from 'react'
import type { LocalEngineStatus, LocalModelId, LocalModelStatus, TranscriptionSettings } from '@shared/speech'
import { formatBytes } from '@shared/i18n/format'
import { call, errorText } from '../../api'
import { t } from '../../i18n/useT'
import { Button, SegmentedControl } from '../../ui'
import { useEvent } from '../data'
import { Card, Notice, Row, Section, SwitchRow } from '../kit'

interface Props {
  tr: TranscriptionSettings
  set(patch: Partial<TranscriptionSettings>): Promise<void>
  /** The helper is there (Settings asks it nothing otherwise). */
  available: boolean
}

export function LocalEngineSection({ tr, set, available }: Props): ReactElement | null {
  const [engine, setEngine] = useState<LocalEngineStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!available) return
    let live = true
    void call('transcription', 'localEngine').then(
      (s) => live && setEngine(s),
      () => live && setEngine(null),
    )
    return () => {
      live = false
    }
  }, [available])
  useEvent('speech-model', (e) => setEngine((s) => (s ? { ...s, models: s.models.map((m) => (m.id === e.model.id ? e.model : m)) } : s)))

  if (!engine?.supported) return null
  const model = (id: LocalModelId): LocalModelStatus | undefined => engine.models.find((m) => m.id === id)
  const speech = model('speech')
  const speakers = model('speakers')
  const download = (id: LocalModelId): void => {
    setError(null)
    void call('transcription', 'downloadModel', id).catch((err: unknown) => setError(errorText(err)))
  }
  const choose = (value: 'system' | 'local'): void => {
    void set({ engine: value }).catch(() => undefined)
    // Choosing it is asking for it: the download starts (its size was on the tile).
    if (value === 'local' && speech && speech.state !== 'ready' && speech.state !== 'downloading') download('speech')
  }
  const toggleSpeakers = (on: boolean): void => {
    void set({ speakers: on }).catch(() => undefined)
    if (on && engine.diarize && speakers && speakers.state !== 'ready' && speakers.state !== 'downloading') download('speakers')
  }

  return (
    <Section title={t('speech.engine.title')}>
      <Card>
        <Row
          anchor="transcription-engine"
          title={t('speech.engine.label')}
          description={tr.engine === 'local' ? t('speech.engine.localDescription', { size: formatBytes(speech?.bytes ?? 0) }) : t('speech.engine.systemDescription')}
        >
          <SegmentedControl
            label={t('speech.engine.label')}
            size="sm"
            value={tr.engine}
            onChange={choose}
            options={[
              { value: 'system', label: t('speech.engine.system') },
              { value: 'local', label: t('speech.engine.local') },
            ]}
          />
        </Row>
        {speech && (tr.engine === 'local' || speech.state !== 'absent') && <ModelRow model={speech} onDownload={() => download('speech')} onError={setError} />}
        {engine.diarize && (
          <>
            <SwitchRow anchor="transcription-speakers" label={t('speech.engine.speakers')} description={t('speech.engine.speakersDescription', { size: formatBytes(speakers?.bytes ?? 0) })} checked={tr.speakers} onChange={toggleSpeakers} />
            {speakers && (tr.speakers || speakers.state !== 'absent') && <ModelRow model={speakers} onDownload={() => download('speakers')} onError={setError} />}
          </>
        )}
        {error && (
          <div className="sk-page__inset">
            <Notice tone="error" onDismiss={() => setError(null)}>
              {error}
            </Notice>
          </div>
        )}
      </Card>
    </Section>
  )
}

/** One model: download with its size, progress with Cancel, ready with Remove, or failed with Try again and Remove. */
function ModelRow({ model, onDownload, onError }: { model: LocalModelStatus; onDownload(): void; onError(message: string): void }): ReactElement {
  const title = model.id === 'speech' ? t('speech.engine.modelSpeech') : t('speech.engine.modelSpeakers')
  const size = formatBytes(model.bytes)
  const remove = (): void => void call('transcription', 'removeModel', model.id).catch((err: unknown) => onError(errorText(err)))
  const cancel = (): void => void call('transcription', 'cancelModel', model.id).catch(() => undefined)
  const description =
    model.state === 'downloading'
      ? t('speech.engine.downloading', { percent: Math.round((model.fraction ?? 0) * 100), size })
      : model.state === 'ready'
        ? t('speech.engine.ready', { size })
        : model.state === 'failed'
          ? t('speech.engine.failed', { reason: model.error ?? '' })
          : t('speech.engine.absent', { size })
  return (
    <Row title={title} description={description}>
      {model.state === 'downloading' && (
        <>
          <progress className="sk-page__progress" max={1} value={model.fraction ?? 0} aria-label={title} />
          <Button size="sm" variant="ghost" onClick={cancel}>
            {t('speech.engine.cancel')}
          </Button>
        </>
      )}
      {/* A model that failed may still have files on disk: they can go too. */}
      {(model.state === 'ready' || model.state === 'failed') && (
        <Button size="sm" variant="ghost" onClick={remove}>
          {t('speech.engine.remove')}
        </Button>
      )}
      {(model.state === 'absent' || model.state === 'failed') && (
        <Button size="sm" variant="secondary" onClick={onDownload}>
          {model.state === 'failed' ? t('speech.engine.retry') : t('speech.engine.download')}
        </Button>
      )}
    </Row>
  )
}
