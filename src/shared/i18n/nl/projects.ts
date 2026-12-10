/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { projects as en } from '../en/projects'
import type { Dutch } from './types'

// Dutch for the projects.* strings: every English key, in English order.
export const projects = {
  'projects.error.off': 'Projectmappen staan uit, of nieuwe chats draaien niet op Claude Code. Zet ze aan in Instellingen › Model en sleutel.',
  'projects.error.empty': 'Zeg eerst wat je wilt bouwen.',
  'projects.error.folder': 'Kies de projectmap met het volledige pad.',
  'projects.error.notProject': 'Dit concept wordt niet in een projectmap gebouwd.',
  'projects.error.gone': 'De projectmap is er niet meer: {dir}',
  'projects.chat.message': 'Bouw dit in mijn projectmap: {description}',
  'projects.chat.context': 'De projectmap is {dir}. Hij draait als het concept "{id}" naast deze chat. Lees eerst CLAUDE.md in de map.',
  'projects.folder.pick': 'Kies een projectmap',
  'projects.new.where': 'Waar bouwen',
  'projects.new.inApp': 'In {brand}',
  'projects.new.inAppHint': 'Je companion bouwt het als concept.',
  'projects.new.inFolder': 'Bouwen in een projectmap',
  'projects.new.inFolderHint': 'Claude Code bewerkt bestanden en voert opdrachten uit in een map op deze computer.',
  'projects.new.template': 'Sjabloon',
  'projects.new.react': '{brand} React',
  'projects.new.reactHint': 'React en Tailwind, uitgevoerd door {brand} zelf. Geen npm nodig.',
  'projects.new.vite': 'Vite-project',
  'projects.new.viteHint': 'Een npm-project. Jij of Claude Code voert npm install uit; {brand} nooit.',
  'projects.new.npmMissing': 'npm is niet gevonden op deze computer. Een Vite-project heeft het nodig.',
  'projects.new.npmScripts': 'Pakketten voeren hun eigen installatiescripts uit als npm ze installeert. Voeg alleen pakketten toe die je vertrouwt.',
  'projects.new.name': 'Naam',
  'projects.new.namePlaceholder': 'Mijn app',
  'projects.new.folder': 'Map',
  'projects.new.choose': 'Kiezen…',
  'projects.new.useDefault': 'Standaard gebruiken',
  'projects.new.folderHint': 'Een lege map krijgt het sjabloon; een map met een atelier-pack.json wordt geopend zoals hij is.',
  'projects.studio.packIt': 'Inpakken…',
  'projects.studio.packItHint': 'Kopieert de bestanden van de map volgens de pakketregels naar het concept en opent daarna Installeren en Delen',
  'projects.studio.left': '{count, plural, one {# bestand bleef buiten} other {# bestanden bleven buiten}}: {first}',
  'projects.studio.reveal': 'Map tonen',
  'projects.studio.readOnly': 'Deze app staat in een map: bewerk hem daar, of vraag het de companion.',
} as const satisfies Dutch<typeof en>
