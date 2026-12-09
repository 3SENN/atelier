/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { closestLocale, type SpeechLocale } from '../src/shared/speech'

// The nearest offered variant for a language the Mac has no recognizer for
// as such: the variant of the country the language is at home in.

const offered = (...ids: string[]): SpeechLocale[] => ids.map((id) => ({ id, name: id, onDevice: false }))

describe('closestLocale', () => {
  it("prefers the language's home country, not its code in capitals", () => {
    // Swedish in Finland or on Åland: Sweden's Swedish (SV would be El Salvador).
    expect(closestLocale(offered('sv-FI', 'sv-SE'), 'sv-AX')?.id).toBe('sv-SE')
    // Arabic in Morocco: Egypt's, CLDR's home for Arabic (AR would be Argentina).
    expect(closestLocale(offered('ar-SA', 'ar-EG'), 'ar-MA')?.id).toBe('ar-EG')
    // Danish in Greenland: Denmark's (DA is no country).
    expect(closestLocale(offered('da-GL', 'da-DK'), 'da-FO')?.id).toBe('da-DK')
    // Japanese set up for another region.
    expect(closestLocale(offered('ja-JP'), 'ja-US')?.id).toBe('ja-JP')
  })

  it('keeps the script apart: Traditional Chinese goes to Taiwan, Simplified to China', () => {
    const zh = offered('zh-CN', 'zh-TW', 'zh-HK')
    expect(closestLocale(zh, 'zh-Hant-MO')?.id).toBe('zh-TW')
    expect(closestLocale(zh, 'zh-SG')?.id).toBe('zh-CN')
  })

  it('keeps English as it was: US English in the US and its territories, British English elsewhere', () => {
    const en = offered('en-US', 'en-GB', 'en-AU')
    expect(closestLocale(en, 'en-NL')?.id).toBe('en-GB')
    expect(closestLocale(en, 'en-PR')?.id).toBe('en-US')
  })

  it('still prefers a variant that runs on this Mac when the home one is not offered', () => {
    const items: SpeechLocale[] = [
      { id: 'sv-FI', name: 'Swedish (Finland)', onDevice: false },
      { id: 'sv-AX', name: 'Swedish (Åland)', onDevice: true },
    ]
    expect(closestLocale(items, 'sv-US')?.id).toBe('sv-AX')
    expect(closestLocale(items, 'nl-NL')).toBeNull()
  })
})
