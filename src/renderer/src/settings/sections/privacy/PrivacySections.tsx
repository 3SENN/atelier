/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, type ReactElement } from 'react'
import type { SettingsPatch } from '@shared/ipc'
import { WEBRTC_POLICIES, type WebrtcPolicy } from '@shared/privacyPack'
import { errorText } from '../../../api'
import { useT } from '../../../i18n/useT'
import { Select, useToast } from '../../../ui'
import { Card, Row, Section, SwitchRow } from '../../kit'
import type { SettingsPageProps } from '../../pageTypes'

// Settings › Privacy's tracking and clear-on-exit sections,
// rendered by the Privacy page. Third-party cookie blocking, clean links
// (PV-06 to PV-08) and Global Privacy Control apply to the next request
// (main's webRequest mux reads them live); clear on exit runs when Atelier quits.

type ClearKey = 'cookies' | 'cache' | 'history'

/** PV-17: Chromium's policies in Brave's words. */
const WEBRTC_LABEL: Record<WebrtcPolicy, 'safety.privacy.webrtc.default' | 'safety.privacy.webrtc.publicAndPrivate' | 'safety.privacy.webrtc.publicOnly' | 'safety.privacy.webrtc.proxiedOnly'> = {
  default: 'safety.privacy.webrtc.default',
  default_public_and_private_interfaces: 'safety.privacy.webrtc.publicAndPrivate',
  default_public_interface_only: 'safety.privacy.webrtc.publicOnly',
  disable_non_proxied_udp: 'safety.privacy.webrtc.proxiedOnly',
}

const CLEAR_ROWS: { key: ClearKey; anchor: string; label: 'safety.privacy.clearCookies' | 'safety.privacy.clearCache' | 'safety.privacy.clearHistory'; body: 'safety.privacy.clearCookiesBody' | 'safety.privacy.clearCacheBody' | 'safety.privacy.clearHistoryBody' }[] = [
  { key: 'cookies', anchor: 'clear-on-exit-cookies', label: 'safety.privacy.clearCookies', body: 'safety.privacy.clearCookiesBody' },
  { key: 'cache', anchor: 'clear-on-exit-cache', label: 'safety.privacy.clearCache', body: 'safety.privacy.clearCacheBody' },
  { key: 'history', anchor: 'clear-on-exit-history', label: 'safety.privacy.clearHistory', body: 'safety.privacy.clearHistoryBody' },
]

export function PrivacySections({ settings, update }: SettingsPageProps): ReactElement {
  const t = useT()
  const toast = useToast()
  const webrtcId = useId()
  const save = (patch: SettingsPatch): void => {
    update(patch).catch((err: unknown) => toast.show({ tone: 'error', message: t('safety.privacy.saveFailed', { message: errorText(err) }) }))
  }
  return (
    <>
      <Section title={t('safety.privacy.title')}>
        <Card>
          <SwitchRow
            anchor="third-party-cookies"
            label={t('safety.privacy.thirdParty')}
            description={t('safety.privacy.thirdPartyBody')}
            checked={settings.blockThirdPartyCookies}
            onChange={(blockThirdPartyCookies) => save({ blockThirdPartyCookies })}
          />
          <SwitchRow
            anchor="clean-links"
            label={t('safety.privacy.cleanLinks')}
            description={t('safety.privacy.cleanLinksBody')}
            checked={settings.cleanLinks}
            onChange={(cleanLinks) => save({ cleanLinks })}
          />
          <SwitchRow
            anchor="global-privacy-control"
            label={t('safety.privacy.gpc')}
            description={t('safety.privacy.gpcBody')}
            checked={settings.globalPrivacyControl}
            onChange={(globalPrivacyControl) => save({ globalPrivacyControl })}
          />
          {/* PV-15 */}
          <SwitchRow
            anchor="fingerprint-protection"
            label={t('safety.privacy.fingerprint')}
            description={t('safety.privacy.fingerprintBody')}
            checked={settings.fingerprintProtection}
            onChange={(fingerprintProtection) => save({ fingerprintProtection })}
          />
          {/* PV-17 */}
          <Row anchor="webrtc-policy" title={t('safety.privacy.webrtc')} description={t('safety.privacy.webrtcBody')} htmlFor={webrtcId}>
            <Select
              id={webrtcId}
              size="sm"
              value={settings.webrtcPolicy}
              options={WEBRTC_POLICIES.map((p) => ({ value: p, label: t(WEBRTC_LABEL[p]) }))}
              onChange={(webrtcPolicy) => save({ webrtcPolicy })}
            />
          </Row>
        </Card>
      </Section>
      <Section title={t('safety.privacy.clearTitle')}>
        <Card>
          {CLEAR_ROWS.map((row) => (
            <SwitchRow
              key={row.key}
              anchor={row.anchor}
              label={t(row.label)}
              description={t(row.body)}
              checked={settings.clearOnExit[row.key]}
              onChange={(on) => save({ clearOnExit: { ...settings.clearOnExit, [row.key]: on } })}
            />
          ))}
        </Card>
      </Section>
    </>
  )
}
