/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Image tools' words in the person's language (Atelier passes its language to
// every page as navigator.language), the way Worlds does it. The English text
// is the key, so the code stays readable; a text missing here shows in
// English (tests/featuredImageTools.test.ts checks that none is).
export const NL = {
  // The page.
  'Image tools': 'Afbeeldingstools',
  'Convert, shrink and turn images. It all happens on this computer: nothing is uploaded.': 'Zet afbeeldingen om, maak ze kleiner of draai ze. Alles gebeurt op deze computer: er wordt niets geüpload.',
  'Add images': 'Afbeeldingen toevoegen',
  'Save all as ZIP': 'Alles opslaan als zip',
  'For all images': 'Voor alle afbeeldingen',
  Images: 'Afbeeldingen',
  'Images ready': 'Afbeeldingen klaar',
  'Remove all': 'Alles verwijderen',
  'No images yet': 'Nog geen afbeeldingen',
  'Drop images here, paste one, or choose them from this computer. You can also open an image with Image tools from a download or a page.':
    'Sleep afbeeldingen hierheen, plak er een, of kies ze op deze computer. Je kunt een afbeelding ook met Afbeeldingstools openen vanuit een download of een pagina.',
  'Drop to add': 'Loslaten om toe te voegen',

  // The settings.
  Format: 'Bestandstype',
  Keep: 'Behouden',
  'Keep saves GIF, BMP and SVG as PNG, and AVIF as WebP.': 'Behouden slaat GIF, BMP en SVG op als PNG, en AVIF als WebP.',
  Quality: 'Kwaliteit',
  'For JPEG and WebP images. Lower makes smaller files.': 'Voor JPEG- en WebP-afbeeldingen. Lager geeft kleinere bestanden.',
  'Lower makes smaller files. Around 80 looks the same to most people.': 'Lager geeft kleinere bestanden. Rond 80 ziet bijna niemand verschil.',
  Size: 'Afmetingen',
  Original: 'Origineel',
  Percent: 'Procent',
  'Fit within': 'Passend in',
  Scale: 'Schaal',
  'Over 100% makes images bigger.': 'Boven 100% worden afbeeldingen groter.',
  'Max width': 'Max. breedte',
  'Max height': 'Max. hoogte',
  'In pixels. Leave one empty for no limit that way.': 'In pixels. Laat er een leeg voor geen grens in die richting.',
  'Also make smaller images bigger': 'Kleinere afbeeldingen ook vergroten',
  'Turn and flip': 'Draaien en spiegelen',
  'Turn left': 'Linksom draaien',
  'Turn right': 'Rechtsom draaien',
  'Flip horizontally': 'Horizontaal spiegelen',
  'Flip vertically': 'Verticaal spiegelen',
  Reset: 'Herstellen',
  'Turned right': 'Rechtsom gedraaid',
  'Turned left': 'Linksom gedraaid',
  'Turned upside down': 'Ondersteboven gedraaid',
  Flipped: 'Gespiegeld',
  '{turn} and flipped': '{turn} en gespiegeld',
  'Converted images leave out hidden details, like where a photo was taken and which camera took it.': 'Omgezette afbeeldingen laten verborgen gegevens weg, zoals waar een foto is gemaakt en met welke camera.',
  'Moving GIFs keep only their first frame.': 'Van bewegende GIF’s blijft alleen het eerste beeld over.',

  // The list.
  '{n} image': '{n} afbeelding',
  '{n} images': '{n} afbeeldingen',
  '{done} of {total} ready': '{done} van {total} klaar',
  '{from} → {to}': '{from} → {to}',
  '{from} → {to}, {change}': '{from} → {to}, {change}',
  'Working…': 'Bezig…',
  'Updating…': 'Bijwerken…',
  'Made smaller to {mp} megapixels to keep things quick.': 'Verkleind tot {mp} megapixel, zodat het snel blijft.',
  'This came out larger than the original.': 'Dit is groter geworden dan het origineel.',
  'This image is too large to open here ({mp} megapixels).': 'Deze afbeelding is te groot om hier te openen ({mp} megapixel).',
  'Couldn’t open this image. It may be damaged, or in a format this browser can’t read.': 'Kon deze afbeelding niet openen. Misschien is hij beschadigd, of in een formaat dat deze browser niet kan lezen.',
  'Couldn’t make this image. Try another format or a smaller size.': 'Kon deze afbeelding niet maken. Probeer een ander bestandstype of kleinere afmetingen.',
  Save: 'Opslaan',
  'Save {name}': '{name} opslaan',
  Remove: 'Verwijderen',
  'Remove {name}': '{name} verwijderen',

  // What the status line says.
  'Added {n} image.': '{n} afbeelding toegevoegd.',
  'Added {n} images.': '{n} afbeeldingen toegevoegd.',
  '“{name}” couldn’t be opened as an image, so it was left out.': '“{name}” kon niet als afbeelding worden geopend en is weggelaten.',
  '{n} files couldn’t be opened as images, so they were left out.': '{n} bestanden konden niet als afbeelding worden geopend en zijn weggelaten.',
  'Up to {max} images at a time: the rest were left out.': 'Maximaal {max} afbeeldingen tegelijk: de rest is weggelaten.',
  'Couldn’t add those images: {reason}': 'Kon die afbeeldingen niet toevoegen: {reason}',
  'Images from web pages can’t be dropped here. Right-click the image and open it with Image tools instead.':
    'Afbeeldingen van webpagina’s kun je hier niet neerzetten. Klik met de rechtermuisknop op de afbeelding en open hem met Afbeeldingstools.',
  'Ready: {totals}.': 'Klaar: {totals}.',
  'Removed {name}.': '{name} is verwijderd.',
  'Removed all images.': 'Alle afbeeldingen zijn verwijderd.',
  'Saved {name}.': '{name} is opgeslagen.',
  'Couldn’t save {name}: {reason}': 'Kon {name} niet opslaan: {reason}',
  'Finishing the images first…': 'Eerst de afbeeldingen afmaken…',
  'There’s nothing to save yet.': 'Er is nog niets om op te slaan.',
  'These come to {size}, more than one ZIP can hold ({max}). Make them smaller, or save some on their own.': 'Samen is dit {size}, meer dan in één zip past ({max}). Maak ze kleiner, of sla er een paar los op.',
  'Making the ZIP…': 'Zip maken…',
  'Couldn’t make the ZIP: {reason}': 'Kon de zip niet maken: {reason}',
  // The ZIP's name.
  images: 'afbeeldingen',
}

const TABLES = { nl: NL }

/** The person's language, as Atelier set it ('en' when there are no words for it here). */
export const lang = (() => {
  const code = String(globalThis.navigator?.language || 'en')
    .toLowerCase()
    .split('-')[0]
  return code in TABLES ? code : 'en'
})()

/** A text in the person's language, with {names} filled in. */
export function t(text, vars = {}) {
  const table = TABLES[lang]
  const out = (table && table[text]) || text
  return out.replace(/\{(\w+)\}/g, (whole, name) => (name in vars ? String(vars[name]) : whole))
}

/** Translates the page's own HTML: data-t for text, data-t-label for aria-label (and the tooltip with it). */
export function translatePage(root = document) {
  document.documentElement.lang = lang
  for (const el of root.querySelectorAll('[data-t]')) el.textContent = t(el.textContent.trim())
  for (const el of root.querySelectorAll('[data-t-label]')) {
    const label = t(el.getAttribute('aria-label') || '')
    el.setAttribute('aria-label', label)
    if (el.hasAttribute('title')) el.setAttribute('title', label)
  }
}
