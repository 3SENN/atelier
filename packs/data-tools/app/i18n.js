/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Data tools' words in the person's language (Atelier passes its language to
// every page as navigator.language), as Worlds does it: the English text is
// the key, so the code stays readable, and a word missing here shows in
// English. Numbers and sizes are written the person's way too.
const NL = {
  'Data tools': 'Datatools',
  // The bar and the tools.
  'Open files': 'Geopende bestanden',
  'Open file…': 'Bestand openen…',
  'Convert and save…': 'Omzetten en opslaan…',
  'Filter rows': 'Rijen filteren',
  'Look in': 'Zoeken in',
  'All columns': 'Alle kolommen',
  View: 'Weergave',
  Table: 'Tabel',
  Tree: 'Boom',
  'First row has the column names': 'Eerste rij bevat de kolomnamen',
  'Read as': 'Lezen als',
  Automatic: 'Automatisch',
  'CSV with semicolons': 'CSV met puntkomma’s',
  'CSV with pipes': 'CSV met verticale strepen',
  Columns: 'Kolommen',
  'Copied.': 'Gekopieerd.',
  'Copying isn’t available here.': 'Kopiëren kan hier niet.',
  'Saving isn’t available here.': 'Opslaan kan hier niet.',
  'That’s too much to copy at once. Save it as a file instead.': 'Dat is te veel om in één keer te kopiëren. Sla het op als bestand.',
  // Starting, reading and problems.
  'Open a data file': 'Open een databestand',
  'CSV, TSV, JSON and JSON Lines, up to 50 MB.': 'CSV, TSV, JSON en JSON Lines, tot 50 MB.',
  'Drop a file here, or paste data with': 'Sleep een bestand hierheen, of plak gegevens met',
  'Your data stays on this computer. Data tools reads it right here and sends nothing anywhere.': 'Je gegevens blijven op deze computer. Datatools leest ze hier en stuurt niets door.',
  'Drop to open': 'Loslaten om te openen',
  'Pasted data': 'Geplakte gegevens',
  'Opening {name}…': '{name} openen…',
  'Reading {name}…': '{name} lezen…',
  'Opened {name}.': '{name} is geopend.',
  'Opened {name}: {rows}, {columns}.': '{name} is geopend: {rows}, {columns}.',
  '{name} is too large to open.': '{name} is te groot om te openen.',
  'It’s {size}. Data tools opens files up to 50 MB.': 'Het is {size}. Datatools opent bestanden tot 50 MB.',
  'Data tools couldn’t read {name}.': 'Datatools kon {name} niet lezen.',
  'Data tools couldn’t read {name} as {format}.': 'Datatools kon {name} niet lezen als {format}.',
  '{name} is empty.': '{name} is leeg.',
  'There’s no data in it to show.': 'Er staan geen gegevens in om te tonen.',
  'Line {line}, column {column}.': 'Regel {line}, kolom {column}.',
  Details: 'Details',
  'Try reading it as': 'Probeer het te lezen als',
  'Try again': 'Opnieuw proberen',
  'Open another file…': 'Ander bestand openen…',
  'A quoted value starts here, but its closing quote is missing.': 'Hier begint een waarde tussen aanhalingstekens, maar het sluitende aanhalingsteken ontbreekt.',
  'The data stops before it’s complete.': 'De gegevens houden op voordat ze compleet zijn.',
  'Something unexpected is here.': 'Hier staat iets onverwachts.',
  'Names in JSON need double quotes.': 'Namen in JSON horen tussen dubbele aanhalingstekens.',
  'JSON needs double quotes here, not single ones.': 'JSON wil hier dubbele aanhalingstekens, geen enkele.',
  'A colon (:) is missing after the name.': 'Na de naam ontbreekt een dubbele punt (:).',
  'A comma is missing between two values.': 'Tussen twee waarden ontbreekt een komma.',
  'There’s a comma just before a closing bracket.': 'Er staat een komma vlak voor een sluithaakje.',
  'This text has no closing quote.': 'Deze tekst heeft geen sluitend aanhalingsteken.',
  'This backslash code isn’t one JSON knows.': 'Deze backslash-code kent JSON niet.',
  'Text in JSON can’t hold a raw line break or tab; it writes them as \\n and \\t.': 'Tekst in JSON kan geen los regeleinde of tab bevatten; JSON schrijft ze als \\n en \\t.',
  'This number isn’t written the way JSON needs.': 'Dit getal is niet geschreven zoals JSON het wil.',
  'There’s more after the end of the data.': 'Na het einde van de gegevens staat nog meer.',
  'This isn’t valid JSON.': 'Dit is geen geldige JSON.',
  // What a file is.
  'CSV, separated by semicolons': 'CSV, gescheiden door puntkomma’s',
  'CSV, separated by tabs': 'CSV, gescheiden door tabs',
  'CSV, separated by pipes': 'CSV, gescheiden door verticale strepen',
  'JSON, the list at {path}': 'JSON, de lijst bij {path}',
  'Western (Windows-1252)': 'West-Europees (Windows-1252)',
  '{n} row': '{n} rij',
  '{n} rows': '{n} rijen',
  '{n} column': '{n} kolom',
  '{n} columns': '{n} kolommen',
  '{shown} of {total} rows': '{shown} van {total} rijen',
  'Column {n}': 'Kolom {n}',
  // The table.
  'This file has column names but no rows.': 'Dit bestand heeft kolomnamen, maar geen rijen.',
  'No rows match “{query}”.': 'Geen rijen passen bij “{query}”.',
  '1 row has a different number of cells than the others; missing cells are shown empty.': '1 rij heeft een ander aantal cellen dan de rest; ontbrekende cellen zijn leeg.',
  '{n} rows have a different number of cells than the others; missing cells are shown empty.': '{n} rijen hebben een ander aantal cellen dan de rest; ontbrekende cellen zijn leeg.',
  'Sorting…': 'Sorteren…',
  'Sorted by {column}, {direction}.': 'Gesorteerd op {column}, {direction}.',
  'Back in the file’s order.': 'Weer in de volgorde van het bestand.',
  'smallest first': 'kleinste eerst',
  'largest first': 'grootste eerst',
  'oldest first': 'oudste eerst',
  'newest first': 'nieuwste eerst',
  'false first': 'onwaar eerst',
  'true first': 'waar eerst',
  'A to Z': 'A tot Z',
  'Z to A': 'Z tot A',
  'Row {n} · {column}': 'Rij {n} · {column}',
  'Enter sorts by this column.': 'Enter sorteert op deze kolom.',
  'Enter sorts the other way.': 'Enter sorteert de andere kant op.',
  // The column list.
  'Worked out from all {n} rows.': 'Berekend uit alle {n} rijen.',
  Number: 'Getal',
  Date: 'Datum',
  'True or false': 'Waar of onwaar',
  Text: 'Tekst',
  Filled: 'Gevuld',
  Empty: 'Leeg',
  Unique: 'Uniek',
  Smallest: 'Kleinste',
  Largest: 'Grootste',
  Average: 'Gemiddelde',
  Sum: 'Som',
  Earliest: 'Vroegste',
  Latest: 'Laatste',
  True: 'Waar',
  False: 'Onwaar',
  'And {n} more columns.': 'En nog {n} kolommen.',
  // The tree.
  'Expand all': 'Alles openklappen',
  'Collapse all': 'Alles dichtklappen',
  'Show {path} as a table ({n} rows)': '{path} als tabel tonen ({n} rijen)',
  'The tree isn’t available for this file.': 'De boom is niet beschikbaar voor dit bestand.',
  list: 'lijst',
  object: 'object',
  '{n} item': '{n} item',
  '{n} items': '{n} items',
  '{n} field': '{n} veld',
  '{n} fields': '{n} velden',
  // Convert and save.
  'Convert and save': 'Omzetten en opslaan',
  'From {name}.': 'Uit {name}.',
  'From {name}: {what}.': 'Uit {name}: {what}.',
  'In the order shown.': 'In de getoonde volgorde.',
  Format: 'Formaat',
  Separator: 'Scheidingsteken',
  Comma: 'Komma',
  'Semicolon (Excel in Dutch and other languages)': 'Puntkomma (Excel in het Nederlands en andere talen)',
  'Protect against spreadsheet formulas': 'Beschermen tegen spreadsheetformules',
  "Puts a ' before cells that start with =, +, - or @, so a spreadsheet shows them as text instead of running them. Plain numbers stay as they are.":
    "Zet een ' voor cellen die met =, +, - of @ beginnen, zodat een spreadsheet ze als tekst toont in plaats van ze uit te voeren. Gewone getallen blijven zoals ze zijn.",
  'For Excel': 'Voor Excel',
  'Adds an invisible mark at the start, so Excel shows accented letters correctly.': 'Zet een onzichtbaar teken aan het begin, zodat Excel letters met accenten goed toont.',
  Layout: 'Opmaak',
  Readable: 'Leesbaar',
  Compact: 'Compact',
  'Numbers and true or false as values': 'Getallen en waar of onwaar als waarden',
  'Off keeps every cell as text, exactly as it is in the file.': 'Uit houdt elke cel als tekst, precies zoals in het bestand.',
  'Only the {n} rows that match the filter': 'Alleen de {n} rijen die bij het filter passen',
  Preview: 'Voorbeeld',
  'The first {n} rows.': 'De eerste {n} rijen.',
  'The start of it.': 'Het begin ervan.',
  Writing: 'Bezig met schrijven',
  Close: 'Sluiten',
  Copy: 'Kopiëren',
  'Save…': 'Opslaan…',
  'Getting it ready…': 'Bezig met klaarmaken…',
  'That’s too much to copy at once: the clipboard takes up to {max} characters. Save it as a file instead.': 'Dat is te veel om in één keer te kopiëren: het klembord neemt tot {max} tekens. Sla het op als bestand.',
  'This comes to more than 50 MB, the most Data tools can save at once. Filter the rows, or pick a more compact format.': 'Dit wordt meer dan 50 MB, het meeste dat Datatools in één keer kan opslaan. Filter de rijen, of kies een compacter formaat.',
  'Choose where to save it…': 'Kies waar je het wilt opslaan…',
  'Saved {name}.': '{name} is opgeslagen.',
}

/** Every language's words but English (the keys). Exported for the tests, which check that every text has its Dutch. */
export const TABLES = { nl: NL }

/** The person's locale, for numbers. */
export const locale = (typeof navigator !== 'undefined' && navigator.language) || 'en'

/** The person's language for words ('en' when Data tools has no words for it here). */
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

/** Translates the page's own HTML: data-t for text, data-t-label for aria-label, data-t-placeholder for placeholder. */
export function translatePage(root = document) {
  document.documentElement.lang = lang
  for (const el of root.querySelectorAll('[data-t]')) el.textContent = t(el.textContent.trim())
  for (const el of root.querySelectorAll('[data-t-label]')) el.setAttribute('aria-label', t(el.getAttribute('aria-label') || ''))
  for (const el of root.querySelectorAll('[data-t-placeholder]')) el.setAttribute('placeholder', t(el.getAttribute('placeholder') || ''))
}

const formats = new Map()

/** A number the person's way (1,234.5 or 1.234,5). */
export function formatNumber(n, options = {}) {
  const key = JSON.stringify(options)
  let format = formats.get(key)
  if (!format) {
    try {
      format = new Intl.NumberFormat(locale, options)
    } catch {
      format = new Intl.NumberFormat('en', options)
    }
    formats.set(key, format)
  }
  return format.format(n)
}

/** A stat: up to four decimals, and very large or very small numbers in scientific notation. */
export function formatValue(x) {
  if (!Number.isFinite(x)) return String(x)
  const abs = Math.abs(x)
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-4)) return formatNumber(x, { notation: 'scientific', maximumSignificantDigits: 6 })
  return formatNumber(x, { maximumFractionDigits: 4 })
}

/** A file size: 512 bytes, 2.1 KB, 48 MB. */
export function formatBytes(bytes) {
  if (bytes < 1024) return t(bytes === 1 ? '{n} byte' : '{n} bytes', { n: formatNumber(bytes) })
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${formatNumber(value, { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`
}
