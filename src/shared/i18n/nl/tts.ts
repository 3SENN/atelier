/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { tts as en } from '../en/tts'
import type { Dutch } from './types'

// Dutch for the tts.* strings: every English key, in English order.
export const tts = {
  'tts.voiceOption': '{name} · {brand}-stem ({language})',
  'tts.voiceOptionMissing': '{name} · {brand}-stem ({language}, niet gedownload)',
  'tts.voiceOptionNotHere': '{name} · {brand}-stem ({language}, niet ondersteund op deze computer)',
  'tts.settings.section': '{brand}-stem',
  'tts.settings.note': 'Natuurlijke stemmen die antwoorden en artikelen voorlezen op deze computer. Niets van wat je leest wordt ergens heen gestuurd. Na het downloaden controleert {brand} of deze computer er snel genoeg voor is. Kies er hier een als stem voor antwoorden, en voor artikelen in Instellingen › Weergave › Lezer.',
  'tts.settings.voices': '{size} MB · {voices}',
  'tts.settings.download': 'Downloaden ({size} MB)',
  'tts.settings.downloading': '{received} van {total} MB',
  'tts.settings.cancel': 'Stoppen',
  'tts.settings.remove': 'Verwijderen',
  'tts.settings.ready': 'Gedownload',
  'tts.settings.failed': 'Het downloaden is niet gelukt: {error}',
  'tts.storage.voices': '{brand}-stemmen',
  'tts.storage.voicesClear': 'Verwijder stemmen',
  'tts.error.disk': 'er is niet genoeg vrije schijfruimte ({size} MB nodig).',
  'tts.error.checksum': 'een bestand klopte niet met zijn controlesom en is weggegooid.',
  'tts.error.http': 'de server antwoordde HTTP {status}.',
  'tts.error.interrupted': 'het werd onderbroken. Controleer de verbinding en probeer opnieuw.',
  'tts.settings.checking': 'Deze computer wordt gecontroleerd…',
  'tts.settings.slowBadge': 'Te traag op deze computer',
  'tts.settings.slow': 'Deze computer maakte spraak op {speed}× de afspeelsnelheid, en de stem heeft {need}× nodig om zonder haperen voor te lezen. De download is verwijderd, en het {language} wordt voorgelezen met de stem van je systeem.',
  'tts.settings.retry': 'Opnieuw proberen ({size} MB)',
  'tts.settings.unsupported.title': 'De {brand}-stem wordt niet ondersteund op deze computer.',
  'tts.settings.unsupported.macIntel': 'Daarvoor is een Mac met Apple silicon nodig, en deze Mac heeft een Intel-processor. Voorlezen blijft werken met de stemmen van je systeem.',
  'tts.settings.unsupported.macRosetta': 'Dit is de Intel-versie van {brand}, op een Mac met Apple silicon. Installeer {brand} voor Apple silicon om de stem te gebruiken. Tot die tijd gebeurt voorlezen met de stemmen van je systeem.',
  'tts.settings.unsupported.processor': 'Er is geen versie van de stem voor de processor van deze computer ({arch}). Voorlezen blijft werken met de stemmen van je systeem.',
  'tts.settings.unsupported.memory': 'Daarvoor is minstens {need} GB geheugen nodig, en deze computer heeft {have} GB. Voorlezen blijft werken met de stemmen van je systeem.',
  'tts.settings.unsupported.threads': 'Daarvoor is een processor met minstens {need} threads nodig, en die van deze computer heeft er {have}. Voorlezen blijft werken met de stemmen van je systeem.',
  'tts.settings.unavailable': 'De {brand}-stem werkt niet op deze computer. Voorlezen gebeurt met de stemmen van je systeem.',
  'tts.settings.appLanguage': 'De {brand}-stem is nog niet beschikbaar in het {language}. Voorlezen gebeurt met de stemmen van je systeem.',
  'tts.settings.otherLanguages': 'Antwoorden in een taal die de {brand}-stem nog niet spreekt, worden voorgelezen met de stem van je systeem.',
  'tts.notice.unsupported': 'De {brand}-stem is nog niet beschikbaar in het {language}. Er wordt voorgelezen met de stem van je systeem.',
  'tts.notice.unsupportedUnknown': 'De {brand}-stem is nog niet beschikbaar in deze taal. Er wordt voorgelezen met de stem van je systeem.',
  'tts.notice.missing': 'De {brand}-stem voor het {language} is niet gedownload. Er wordt voorgelezen met de stem van je systeem.',
  'tts.notice.device': 'De {brand}-stem wordt niet ondersteund op deze computer. Er wordt voorgelezen met de stem van je systeem.',
  'tts.notice.slow': 'Deze computer is te traag voor de {brand}-stem in het {language}. Er wordt voorgelezen met de stem van je systeem.',
  'tts.notice.runtime': 'De {brand}-stem kon niet starten. Er wordt voorgelezen met de stem van je systeem.',
  'tts.notice.download': 'Downloaden ({size} MB)',
  'tts.offer': '{brand}-stem',
  'tts.offer.title': 'Download een natuurlijke stem die op deze computer voorleest ({size} MB)',
  'tts.hud.system': 'Voorgelezen met de stem van je systeem: de {brand}-stem is nog niet beschikbaar in het {language}.',
} as const satisfies Dutch<typeof en>
