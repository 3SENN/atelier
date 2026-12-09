/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { features as en } from '../en/features'
import type { Dutch } from './types'

// Dutch for the features.* strings: every English key, in English order.
export const features = {
  'features.page.title': 'Functies',
  'features.page.description': 'Kies wat {brand} draait. Een functie die uit staat is weg, niet alleen verborgen: er draait niets van, en weer aanzetten brengt alles terug wat je had.',

  'features.ai.section': 'Companion en AI',
  'features.ai.switch': 'Companion en AI',
  'features.ai.description': 'Je companion en alles wat een model gebruikt: chats, routines, skills, connectors, geheugen, samenvattingen van vergaderingen en Vraag op pagina’s. Uit is {brand} een browser die niets naar een model stuurt.',
  'features.ai.offNote': 'AI staat uit. Er gaat niets naar een model, en je chats, routines en instellingen wachten hier tot je het weer aanzet.',
  'features.ai.offNoModel': 'AI staat uit in Instellingen › Functies, dus er gaat niets naar een model. Zet het daar eerst aan.',
  'features.ai.offTitle': 'AI uitzetten?',
  'features.ai.offIntro': 'Tot je het weer aanzet, verdwijnt dit:',
  'features.ai.off.panel': 'Het companion-paneel, chats en het onderdeel Chats',
  'features.ai.off.ask': 'Vraag en Leg uit op pagina’s, in de adresbalk en op een nieuw tabblad',
  'features.ai.off.routines': 'Routines (ze pauzeren en houden hun tijden), skills en connectors',
  'features.ai.off.more': 'Geheugen, samenvattingen van vergaderingen, snelle beslissingen en spraakopdrachten',
  'features.ai.offKept': 'Er wordt niets verwijderd. Vertalen en transcriberen op deze computer blijven werken.',
  'features.ai.offConfirm': 'AI uitzetten',
  'features.ai.memory': 'Geheugen',
  'features.ai.memory.description': 'Je companion onthoudt wat voor jou belangrijk is, voor nieuwe chats. Bekijk en wijzig wat hij weet in Instellingen › Geheugen.',
  'features.ai.tips': 'Tips terwijl een chat werkt',
  'features.ai.tips.description': 'Korte tips over wat je companion kan, terwijl hij aan een antwoord werkt.',
  'features.ai.model': 'Model en sleutel',
  'features.ai.model.description': 'Welk model je companion gebruikt, en de sleutel of het account waarop hij draait.',

  'features.tools.section': 'Ingebouwde hulpmiddelen',
  'features.meetings': 'Vergaderingen',
  'features.meetings.description': 'Biedt aan aantekeningen te maken als een gesprek begint, neemt op en transcribeert op deze computer, en bewaart je vergadernotities. Uit luistert niets naar gesprekken.',
  'features.voice': 'Spraak',
  'features.voice.description': 'Praat met je companion, laat antwoorden voorlezen en herschrijf tekst met je stem. Elk onderdeel heeft een eigen schakelaar.',
  'features.phone': 'Je telefoon',
  'features.phone.description': 'Koppel een telefoon aan {brand} op deze computer. Er draait niets tot je er een koppelt.',
  'features.packs': 'Packs en extensies',
  'features.packs.description': 'De apps, hulpmiddelen en thema’s die je hebt toegevoegd, en je Chrome-extensies. Elk heeft een eigen schakelaar.',
  'features.privacy': 'Privacybescherming',
  'features.privacy.description': 'Advertenties en trackers blokkeren, cookiemeldingen verbergen, bescherming tegen fingerprinting en meer. Vanaf het begin aan.',
  'features.open': 'Openen',
  'features.managed': 'Je organisatie stelt dit in, dus je kunt het hier niet wijzigen.',

  'features.off.ai.title': 'AI staat uit',
  'features.off.ai.description': 'Chats, routines, skills en connectors horen bij AI, en dat staat uit in Instellingen › Functies. Zet het aan om ze weer te gebruiken; er is niets verwijderd.',
  'features.off.meetings.title': 'Vergaderingen staan uit',
  'features.off.meetings.description': 'Vergaderingen staan uit in Instellingen › Functies, dus er luistert niets naar gesprekken. Zet ze aan om weer aantekeningen te maken en je vergaderingen te zien; er is niets verwijderd.',
  'features.off.turnOn': 'Aanzetten',
  'features.off.settings': 'Open Instellingen › Functies',
  'features.off.managed': 'Je organisatie heeft dit uitgezet in {brand}. Vraag je IT-afdeling als je het nodig hebt.',
  // ST-77: an off feature's row in the sidebar's More menu.
  'features.offered.description': 'Uit · open om aan te zetten',

  'features.welcome.justBrowser': 'Alleen de browser',
  'features.welcome.justBrowserHint': 'Zet AI uit. Je kunt het altijd aanzetten in Instellingen › Functies.',
  'features.welcome.openBrowser': 'Open de browser',
  'features.welcome.aiOff': 'AI staat uit, dus {brand} is gewoon de browser. Je zet het altijd weer aan in Instellingen › Functies.',
  'features.welcome.aiOffManaged': 'Je organisatie heeft AI uitgezet, dus {brand} is gewoon de browser.',
} as const satisfies Dutch<typeof en>
