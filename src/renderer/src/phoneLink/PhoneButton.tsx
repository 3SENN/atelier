/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The phone in the sidebar footer (the phone link): there once a phone is
// paired, a dot when it is connected, the needs-you dot while it asks
// something here. It opens Settings › Your phone.
import { useRef, type ReactElement } from 'react'
import { Smartphone } from 'lucide-react'
import { call } from '../api'
import { useT } from '../i18n/useT'
import { useTooltip } from '../ui/Tooltip'
import { connectedPhone, usePhoneAsks, usePhoneLink } from './store'
import './phoneLink.css'

export function PhoneButton(): ReactElement | null {
  const t = useT()
  const status = usePhoneLink()
  const asks = usePhoneAsks()
  const ref = useRef<HTMLButtonElement>(null)
  const phone = connectedPhone(status)
  const label = asks[0] ? t('phoneLink.button.asks', { phone: asks[0].phoneName }) : phone ? t('phoneLink.button.connected', { phone: phone.name }) : t('phoneLink.button.away')
  useTooltip(ref, { label, side: 'top' })
  if (!status || status.phones.length === 0) return null
  return (
    <button ref={ref} type="button" className="pl-footer" data-connected={phone ? '' : undefined} data-asking={asks.length > 0 ? '' : undefined} aria-label={label} onClick={() => void call('pages', 'open', 'atelier://settings/phone')}>
      <Smartphone size={15} aria-hidden />
      <span className="pl-footer__dot" aria-hidden />
    </button>
  )
}
