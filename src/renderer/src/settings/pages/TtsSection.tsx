/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState, type ReactElement } from 'react'
import { TTS_LANGUAGES, TTS_VOICES, ttsLanguageFor, type TtsLanguage, type TtsStatus } from '@shared/tts'
import { call, errorText } from '../../api'
import { useLanguage, useT } from '../../i18n/useT'
import { Badge, Button, Spinner } from '../../ui'
import { languageName, ttsUnsupportedText } from '../../voice/ttsVoices'
import { Card, Notice, Row, Section } from '../kit'

// Settings › Voice › Atelier voice (ST-16, RD-06): each language's voices as an optional download, with its size,
// progress, and Stop or Remove. The language Atelier is shown in comes first. A computer that can't run the voice
// says why and offers nothing; a language this computer turned out too slow for says so, with Try again (ST-16a).

type Action = 'install' | 'cancel' | 'remove'

export function TtsSection({ status, reload }: { status: TtsStatus | null; reload(): void }): ReactElement | null {
  const t = useT()
  const { language: appLanguage } = useLanguage()
  const [error, setError] = useState<string | null>(null)
  if (!status) return null
  const act = (action: Action, language: TtsLanguage): void => {
    setError(null)
    void call('tts', action, language)
      .then(reload)
      .catch((err: unknown) => setError(errorText(err)))
  }
  const own = ttsLanguageFor(appLanguage)
  const languages = [...TTS_LANGUAGES].sort((a, b) => Number(b === own) - Number(a === own))
  const mb = (bytes: number): string => String(Math.round(bytes / 1e6))
  const times = (n: number): string => n.toLocaleString(appLanguage, { maximumFractionDigits: 1 })
  return (
    <Section title={t('tts.settings.section')} note={t('tts.settings.note')}>
      {status.unsupported ? (
        <Notice tone="warning">
          <strong>{t('tts.settings.unsupported.title')}</strong> {ttsUnsupportedText(status.unsupported, t)}
        </Notice>
      ) : TTS_LANGUAGES.every((l) => status.languages[l].state === 'unavailable') ? (
        <Notice>{t('tts.settings.unavailable')}</Notice>
      ) : (
        <>
          {!own && <Notice>{t('tts.settings.appLanguage', { language: languageName(appLanguage) })}</Notice>}
          <Card>
            {languages.map((language) => {
              const s = status.languages[language]
              const voices = TTS_VOICES.filter((v) => v.language === language).map((v) => v.name).join(', ')
              const size = s.state === 'absent' || s.state === 'failed' || s.state === 'downloading' ? mb(s.total) : null
              const description =
                s.state === 'slow' ? t('tts.settings.slow', { speed: times(s.speed), need: times(s.need), language: languageName(language) }) : size ? t('tts.settings.voices', { size, voices }) : voices
              return (
                <Row
                  key={language}
                  anchor={`tts-${language}`}
                  title={
                    <>
                      {languageName(language)}{' '}
                      {s.state === 'ready' && <Badge tone="success">{t('tts.settings.ready')}</Badge>}
                      {s.state === 'downloading' && <Badge tone="info">{t('tts.settings.downloading', { received: mb(s.received), total: mb(s.total) })}</Badge>}
                      {s.state === 'checking' && <Badge tone="info">{t('tts.settings.checking')}</Badge>}
                      {s.state === 'slow' && <Badge tone="warning">{t('tts.settings.slowBadge')}</Badge>}
                    </>
                  }
                  description={
                    <>
                      {description}
                      {s.state === 'failed' && <span className="sp-field__error"> {t('tts.settings.failed', { error: s.error })}</span>}
                    </>
                  }
                >
                  {s.state === 'checking' && <Spinner size={14} />}
                  {s.state === 'slow' && (
                    <Button size="sm" variant="ghost" onClick={() => act('install', language)}>
                      {t('tts.settings.retry', { size: mb(s.total) })}
                    </Button>
                  )}
                  {(s.state === 'absent' || s.state === 'failed') && (
                    <Button size="sm" variant="secondary" onClick={() => act('install', language)}>
                      {t('tts.settings.download', { size: mb(s.total) })}
                    </Button>
                  )}
                  {s.state === 'downloading' && (
                    <Button size="sm" variant="ghost" onClick={() => act('cancel', language)}>
                      {t('tts.settings.cancel')}
                    </Button>
                  )}
                  {s.state === 'ready' && !s.external && (
                    <Button size="sm" variant="ghost" onClick={() => act('remove', language)}>
                      {t('tts.settings.remove')}
                    </Button>
                  )}
                </Row>
              )
            })}
          </Card>
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
    </Section>
  )
}
