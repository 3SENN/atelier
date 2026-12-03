/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { pageTools as en } from '../en/pageTools'
import type { Dutch } from './types'

// Dutch for the pageTools.* strings: every English key, in English order.
export const pageTools = {
  'pageTools.image.saveAs': 'Afbeelding opslaan als',
  'pageTools.image.original': 'Origineel…',
  'pageTools.image.png': 'PNG…',
  'pageTools.image.jpeg': 'JPEG…',
  'pageTools.image.webp': 'WebP…',
  'pageTools.image.openWith': 'Afbeelding openen met',
  'pageTools.image.saved': 'Afbeelding opgeslagen',
  'pageTools.image.savedClean': 'Opgeslagen als {format}, zonder locatie- of cameragegevens',
  'pageTools.image.failed': 'Deze afbeelding kon niet worden opgeslagen.',
  'pageTools.image.tooBig': 'Deze afbeelding is te groot om om te zetten.',
  'pageTools.image.unreadable': 'Deze afbeelding kon niet worden gelezen.',
  'pageTools.image.filter': '{format}-afbeelding',
  'pageTools.openWith.viewer': 'Bestandsweergave',
  'pageTools.openWith.item': 'Openen met {app}',
  'pageTools.openWith.failed': 'Dat kon daar niet worden geopend.',
  'pageTools.openWith.notReady': 'Die download is nog niet klaar.',
  'pageTools.openWith.gone': 'Dat bestand is er niet meer.',
  'pageTools.capture.label': 'Schermafbeelding maken',
  'pageTools.capture.hint': 'Sleep om een gebied te kiezen',
  'pageTools.capture.hintArea': 'Enter kopieert het, Esc begint opnieuw',
  'pageTools.capture.copy': 'Kopiëren',
  'pageTools.capture.save': 'Opslaan…',
  'pageTools.capture.visible': 'Zichtbaar deel kopiëren',
  'pageTools.capture.fullPage': 'Hele pagina opslaan…',
  'pageTools.capture.close': 'Sluiten',
  'pageTools.capture.copied': 'Schermafbeelding gekopieerd',
  'pageTools.capture.saved': 'Schermafbeelding opgeslagen',
  'pageTools.capture.failed': 'De schermafbeelding kon niet worden gemaakt.',
  'pageTools.capture.trimmed': 'De pagina is erg lang, dus hij stopt na {height} pixels.',
  'pageTools.color.label': 'Kleur kiezen',
  'pageTools.color.hint': 'Klik om een kleur te kopiëren. Shift-klik kopieert hem als rgb().',
  'pageTools.color.copied': '{color} gekopieerd',
  'pageTools.command.screenshot': 'Schermafbeelding van deze pagina maken',
  'pageTools.command.color': 'Kleur kiezen op deze pagina',
  'pageTools.command.subtitle': 'Paginahulpmiddelen',
} as const satisfies Dutch<typeof en>
