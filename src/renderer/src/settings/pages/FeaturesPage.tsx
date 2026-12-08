/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Settings › Features (ST-70 to ST-75): what Atelier runs at all, in one
// place. The AI switch comes first (Firefox's "Block AI enhancements" is the
// model: one switch, a confirmation that lists what goes, and nothing
// deleted), then the built-in tools. A switch here is the same setting as on
// its own page, so both always agree; the rows that need more than a switch
// open their page.
import type { ReactElement } from 'react'
import { useT } from '../../i18n/useT'
import { Button, Kbd, useConfirm } from '../../ui'
import { Card, Notice, PageHeader, Row, Section, SwitchRow } from '../kit'
import type { SettingsPageProps } from '../pageTypes'

// What the confirmation lists as going away when AI is turned off.
const OFF_LINES = ['features.ai.off.panel', 'features.ai.off.ask', 'features.ai.off.routines', 'features.ai.off.more'] as const

export function FeaturesPage({ settings, update, onOpenSection }: SettingsPageProps & { onOpenSection(id: string): void }): ReactElement {
  const t = useT()
  const confirm = useConfirm()
  const ai = settings.aiEnabled
  // ST-76: a switch the organisation's policy sets can't be moved, and says why.
  const managed = settings.managed ?? {}
  const note = (description: string, key: keyof typeof managed): string => (managed[key] === undefined ? description : `${description} ${t('features.managed')}`)
  const [readerBefore, readerAfter] = t('reader.settings.button.description').split('{keys}')

  // ST-72: turning AI off says what goes, and that nothing is deleted; turning it on just does it.
  const setAi = async (on: boolean): Promise<void> => {
    if (!on) {
      const sure = await confirm({
        title: t('features.ai.offTitle'),
        // Plain lines, so the overlay draws it like every other confirmation (its text keeps line breaks).
        message: [
          t('features.ai.offIntro'),
          ...OFF_LINES.map((k) => `• ${t(k)}`),
          '',
          t('features.ai.offKept'),
        ].join('\n'),
        confirmLabel: t('features.ai.offConfirm'),
      })
      if (!sure) return
    }
    await update({ aiEnabled: on })
  }

  const link = (page: string): ReactElement => (
    <Button size="sm" variant="secondary" onClick={() => onOpenSection(page)}>
      {t('features.open')}
    </Button>
  )

  return (
    <>
      <PageHeader title={t('features.page.title')} description={t('features.page.description')} />
      <Section title={t('features.ai.section')}>
        <Card>
          <SwitchRow anchor="features-ai" label={t('features.ai.switch')} description={note(t('features.ai.description'), 'aiEnabled')} checked={ai} disabled={managed.aiEnabled !== undefined} onChange={(on) => void setAi(on)} />
          {ai ? (
            <>
              <SwitchRow anchor="features-memory" label={t('features.ai.memory')} description={t('features.ai.memory.description')} checked={settings.memory} onChange={(memory) => void update({ memory })} />
              <SwitchRow anchor="features-chat-tips" label={t('features.ai.tips')} description={t('features.ai.tips.description')} checked={settings.chatTips} onChange={(chatTips) => void update({ chatTips })} />
              <Row anchor="features-model" title={t('features.ai.model')} description={t('features.ai.model.description')}>
                {link('model')}
              </Row>
              <Row anchor="features-voice" title={t('features.voice')} description={t('features.voice.description')}>
                {link('voice')}
              </Row>
            </>
          ) : (
            <Notice>{t('features.ai.offNote')}</Notice>
          )}
        </Card>
      </Section>
      <Section title={t('features.tools.section')}>
        <Card>
          <SwitchRow anchor="features-meetings" label={t('features.meetings')} description={note(t('features.meetings.description'), 'meetings')} checked={settings.meetings} disabled={managed.meetings !== undefined} onChange={(meetings) => void update({ meetings })} />
          <SwitchRow
            anchor="features-reader"
            label={t('reader.settings.button')}
            description={
              <>
                {readerBefore}
                <Kbd shortcut="Alt+CmdOrCtrl+R" />
                {readerAfter}
              </>
            }
            checked={settings.readerButton}
            onChange={(readerButton) => void update({ readerButton })}
          />
          <SwitchRow anchor="features-translate" label={t('translate.settings.offer')} description={t('translate.settings.offer.description')} checked={settings.translate.offer} onChange={(offer) => void update({ translate: { ...settings.translate, offer } })} />
          <SwitchRow anchor="features-pip" label={t('settings.appearance.pip')} description={t('settings.appearance.pip.description')} checked={settings.autoPictureInPicture} onChange={(autoPictureInPicture) => void update({ autoPictureInPicture })} />
          <SwitchRow anchor="features-now-playing" label={t('media.settings.button')} description={t('media.settings.button.description')} checked={settings.nowPlayingButton} onChange={(nowPlayingButton) => void update({ nowPlayingButton })} />
          <Row anchor="features-phone" title={t('features.phone')} description={t('features.phone.description')}>
            {link('phone')}
          </Row>
          <Row anchor="features-packs" title={t('features.packs')} description={t('features.packs.description')}>
            {link('extensions')}
          </Row>
          <Row anchor="features-privacy" title={t('features.privacy')} description={t('features.privacy.description')}>
            {link('privacy')}
          </Row>
        </Card>
      </Section>
    </>
  )
}
