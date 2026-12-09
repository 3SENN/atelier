/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// PDF tools' words in the person's language (Atelier passes its language to
// every page as navigator.language), as the other featured packs do it: the
// English text is the key, so the code stays readable, and a text missing
// here shows in English (tests/featuredPdfTools.test.ts checks that none is).
// Numbers are written the person's way too.
export const NL = {
  // The page.
  'PDF tools': 'Pdf-tools',
  'Add files…': 'Bestanden toevoegen…',
  'Save PDF…': 'Pdf opslaan…',
  'Select all': 'Alles selecteren',
  'Clear selection': 'Selectie wissen',
  'Selected pages': 'Geselecteerde pagina’s',
  'Turn left': 'Linksom draaien',
  'Turn right': 'Rechtsom draaien',
  'Move earlier': 'Naar voren',
  'Move later': 'Naar achteren',
  'Remove pages': 'Pagina’s verwijderen',
  Undo: 'Ongedaan maken',
  'Remove all': 'Alles verwijderen',
  Close: 'Sluiten',
  Stop: 'Stoppen',
  Pages: 'Pagina’s',
  'Drop to add': 'Loslaten om toe te voegen',

  // Before anything is added.
  'Add PDFs or pictures': 'Voeg pdf’s of afbeeldingen toe',
  'Merge PDFs, put their pages in a new order, turn them, take some out or split them up. PNG and JPEG pictures become pages too.':
    'Voeg pdf’s samen, zet hun pagina’s in een andere volgorde, draai ze, haal er een paar uit of splits ze. Ook PNG- en JPEG-afbeeldingen worden pagina’s.',
  'Drop files here, or paste with': 'Sleep bestanden hierheen, of plak met',
  'Your files stay on this computer. PDF tools works on them right here and sends nothing anywhere.': 'Je bestanden blijven op deze computer. Pdf-tools werkt er hier mee en stuurt niets door.',

  // The pages.
  '{n} page': '{n} pagina',
  '{n} pages': '{n} pagina’s',
  '{n} files': '{n} bestanden',
  '{n} of {total} selected': '{n} van {total} geselecteerd',
  'Page {n}': 'Pagina {n}',
  '{name} · p. {n}': '{name} · blz. {n}',
  '{name}, page {n}': '{name}, pagina {n}',
  'turned right': 'rechtsom gedraaid',
  'upside down': 'ondersteboven',
  'turned left': 'linksom gedraaid',
  'Arrow keys move between pages. Space selects a page and Shift selects a run. {key} with an arrow key moves the selected pages. R turns them right, Shift+R left, and Delete removes them.':
    'Met de pijltjestoetsen ga je van pagina naar pagina. Spatie selecteert een pagina en Shift een reeks. {key} met een pijltjestoets verplaatst de geselecteerde pagina’s. R draait ze rechtsom, Shift+R linksom, en Delete verwijdert ze.',

  // The panel.
  Saving: 'Opslaan',
  'When saving': 'Bij het opslaan',
  'Remove document details': 'Documentgegevens weglaten',
  'Leaves out the title, author, the programs that made it, the dates and where photos were taken. The pages look the same.':
    'Laat de titel, de auteur, de programma’s waarmee het is gemaakt, de datums en de plek waar foto’s zijn genomen weg. De pagina’s zien er hetzelfde uit.',
  'Number the pages': 'Pagina’s nummeren',
  'A small number at the bottom of each page.': 'Een klein nummer onder aan elke pagina.',
  'Save as a new PDF…': 'Opslaan als nieuwe pdf…',
  'Select pages to save them as a PDF of their own.': 'Selecteer pagina’s om ze als een eigen pdf op te slaan.',
  'Page {pages} as a new PDF.': 'Pagina {pages} als nieuwe pdf.',
  'Pages {pages} as a new PDF.': 'Pagina’s {pages} als nieuwe pdf.',
  Split: 'Splitsen',
  'Every page': 'Elke pagina',
  'By ranges': 'Per reeks',
  'Pages for each PDF': 'Pagina’s per pdf',
  'Split into PDFs…': 'Splitsen in pdf’s…',
  'The one page as a PDF.': 'De ene pagina als pdf.',
  'One PDF for each of the {n} pages, in a ZIP.': 'Een pdf voor elk van de {n} pagina’s, in een zip.',
  'One PDF: pages {ranges}.': 'Eén pdf: pagina’s {ranges}.',
  '{n} PDFs in a ZIP: pages {ranges}.': '{n} pdf’s in een zip: pagina’s {ranges}.',
  'Pages {pages} aren’t in any of them.': 'Pagina’s {pages} zitten in geen ervan.',
  'Type the pages for each PDF, such as 1-3, 4-8.': 'Typ de pagina’s voor elke pdf, zoals 1-3, 4-8.',
  'Pages count from 1.': 'Pagina’s tellen vanaf 1.',
  '“{part}” goes past the last page, {n}.': '“{part}” gaat voorbij de laatste pagina, {n}.',
  '“{part}” isn’t a page or a range, such as 1-3.': '“{part}” is geen pagina of reeks, zoals 1-3.',
  Pictures: 'Afbeeldingen',
  'Picture format': 'Afbeeldingsformaat',
  Sharpness: 'Scherpte',
  'Screen (96 dpi)': 'Scherm (96 dpi)',
  'Documents (150 dpi)': 'Documenten (150 dpi)',
  'Print (300 dpi)': 'Afdrukken (300 dpi)',
  'Only the selected pages': 'Alleen de geselecteerde pagina’s',
  'Save as pictures…': 'Opslaan als afbeeldingen…',
  'One picture.': 'Eén afbeelding.',
  '{n} pictures, one for each page, in a ZIP.': '{n} afbeeldingen, één per pagina, in een zip.',
  'Everything happens on this computer. Bookmarks, fillable form fields and links between pages aren’t carried over to the new PDF.':
    'Alles gebeurt op deze computer. Bladwijzers, invulbare formuliervelden en links tussen pagina’s gaan niet mee naar de nieuwe pdf.',

  // Adding files.
  'Pasted picture': 'Geplakte afbeelding',
  'Opening {name}…': '{name} openen…',
  'Opening {name} ({n} of {total})…': '{name} openen ({n} van {total})…',
  'Added {name}: {pages}.': '{name} toegevoegd: {pages}.',
  'Added {name}.': '{name} toegevoegd.',
  'Added {n} files: {pages}.': '{n} bestanden toegevoegd: {pages}.',
  '{n} more files were left out.': 'Nog {n} bestanden zijn weggelaten.',
  '“{name}” is protected with a password or locked against changes, so PDF tools can’t use its pages.':
    '“{name}” is beveiligd met een wachtwoord of vergrendeld tegen wijzigingen, dus Pdf-tools kan de pagina’s niet gebruiken.',
  '“{name}” isn’t a PDF, PNG or JPEG.': '“{name}” is geen pdf, PNG of JPEG.',
  '“{name}” couldn’t be read as a picture. It may be damaged.': '“{name}” kon niet als afbeelding worden gelezen. Misschien is het beschadigd.',
  '“{name}” would take the files past {max}, the most PDF tools holds at once.': 'Met “{name}” zouden de bestanden samen boven {max} komen, het meeste dat Pdf-tools tegelijk kan houden.',
  '“{name}” would take the document past {max} pages, the most PDF tools holds at once.': 'Met “{name}” zou het document boven {max} pagina’s komen, het meeste dat Pdf-tools tegelijk kan houden.',
  '“{name}” couldn’t be read.': '“{name}” kon niet worden gelezen.',
  '“{name}” couldn’t be opened. It may be damaged, or not really a PDF.': '“{name}” kon niet worden geopend. Misschien is het beschadigd, of is het eigenlijk geen pdf.',
  'Couldn’t add those files: {reason}': 'Kon die bestanden niet toevoegen: {reason}',
  'Add files takes files up to 50 MB each. Drop bigger ones here, or open them with PDF tools from Downloads or Files.':
    'Bestanden toevoegen neemt bestanden tot 50 MB per stuk. Sleep grotere hierheen, of open ze met Pdf-tools vanuit Downloads of Bestanden.',

  // Changing the pages.
  'Turned page {n} right.': 'Pagina {n} rechtsom gedraaid.',
  'Turned page {n} left.': 'Pagina {n} linksom gedraaid.',
  'Turned {n} pages right.': '{n} pagina’s rechtsom gedraaid.',
  'Turned {n} pages left.': '{n} pagina’s linksom gedraaid.',
  'Removed 1 page.': '1 pagina verwijderd.',
  'Removed {n} pages.': '{n} pagina’s verwijderd.',
  'Removed all pages.': 'Alle pagina’s verwijderd.',
  'Moved to place {n}.': 'Verplaatst naar plek {n}.',
  'Moved {n} pages.': '{n} pagina’s verplaatst.',
  'Undone.': 'Ongedaan gemaakt.',
  'Done again.': 'Opnieuw gedaan.',

  // Saving.
  'Making the PDF…': 'De pdf maken…',
  'Splitting…': 'Splitsen…',
  'Making pictures…': 'Afbeeldingen maken…',
  'Choose where to save it…': 'Kies waar je het wilt opslaan…',
  'Saved {name}.': '{name} is opgeslagen.',
  'Stopped.': 'Gestopt.',
  'Saving isn’t available here.': 'Opslaan kan hier niet.',
  'the PDF': 'de pdf',
  'the PDFs': 'de pdf’s',
  'Couldn’t make {what}: {reason}': 'Kon {what} niet maken: {reason}',
  'Couldn’t read “{name}” to save it. It may be damaged.': 'Kon “{name}” niet lezen om op te slaan. Misschien is het beschadigd.',
  'Couldn’t make the pictures: {reason}': 'Kon de afbeeldingen niet maken: {reason}',
  'Couldn’t save {name}: {reason}': 'Kon {name} niet opslaan: {reason}',
  'This comes to {size}, more than the {max} PDF tools can save at once. Save fewer pages, or split them.': 'Dit wordt {size}, meer dan de {max} die Pdf-tools in één keer kan opslaan. Sla minder pagina’s op, of splits ze.',
  'These pictures come to more than {max}, the most PDF tools can save at once. Choose JPEG, a lower sharpness, or fewer pages.':
    'Deze afbeeldingen worden samen meer dan {max}, het meeste dat Pdf-tools in één keer kan opslaan. Kies JPEG, een lagere scherpte of minder pagina’s.',
  // The names of what is saved.
  '{name} (edited)': '{name} (bewerkt)',
  '{name} (merged)': '{name} (samengevoegd)',
  '{name} (page {pages})': '{name} (pagina {pages})',
  '{name} (pages {pages})': '{name} (pagina’s {pages})',
  '{name} ({n} pages)': '{name} ({n} pagina’s)',
  '{name} (split)': '{name} (gesplitst)',
  '{name} (pictures)': '{name} (afbeeldingen)',
}

/** Every language's words but English (the keys). */
export const TABLES = { nl: NL }

/** The person's locale, for numbers. */
export const locale = (typeof navigator !== 'undefined' && navigator.language) || 'en'

/** The person's language for words ('en' when PDF tools has no words for it here). */
export const lang = (() => {
  const code = String(locale).toLowerCase().split('-')[0]
  return code in TABLES ? code : 'en'
})()

/** A text in the person's language, with {names} filled in. */
export function t(text, vars = {}) {
  const table = TABLES[lang]
  const out = (table && table[text]) || text
  return out.replace(/\{(\w+)\}/g, (whole, name) => (name in vars ? String(vars[name]) : whole))
}

/** Translates the page's own HTML: data-t for text, data-t-label for aria-label. */
export function translatePage(root = document) {
  document.documentElement.lang = lang
  for (const el of root.querySelectorAll('[data-t]')) el.textContent = t(el.textContent.trim())
  for (const el of root.querySelectorAll('[data-t-label]')) el.setAttribute('aria-label', t(el.getAttribute('aria-label') || ''))
}

let numbers = null

/** A whole number the person's way (1,234 or 1.234). */
export function formatNumber(n) {
  if (!numbers) {
    try {
      numbers = new Intl.NumberFormat(locale)
    } catch {
      numbers = new Intl.NumberFormat('en')
    }
  }
  return numbers.format(n)
}
