/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The page tools' English strings (PT-01 to PT-04): Save image as, the
// screenshot overlay, the colour picker, and Open with on files.
export const pageTools = {
  'pageTools.image.saveAs': 'Save image as',
  'pageTools.image.original': 'Original…',
  'pageTools.image.png': 'PNG…',
  'pageTools.image.jpeg': 'JPEG…',
  'pageTools.image.webp': 'WebP…',
  'pageTools.image.openWith': 'Open image with',
  'pageTools.image.saved': 'Image saved',
  'pageTools.image.savedClean': 'Saved as {format}, without location or camera details',
  'pageTools.image.failed': 'This image couldn’t be saved.',
  'pageTools.image.tooBig': 'This image is too big to convert.',
  'pageTools.image.unreadable': 'This picture couldn’t be read.',
  'pageTools.image.filter': '{format} image',
  'pageTools.openWith.viewer': 'File viewer',
  'pageTools.openWith.item': 'Open with {app}',
  'pageTools.openWith.failed': 'That couldn’t be opened there.',
  'pageTools.openWith.notReady': 'That download hasn’t finished yet.',
  'pageTools.openWith.gone': 'That file isn’t there any more.',
  'pageTools.capture.label': 'Take a screenshot',
  'pageTools.capture.hint': 'Drag to choose an area',
  'pageTools.capture.hintArea': 'Enter copies it, Esc starts over',
  'pageTools.capture.copy': 'Copy',
  'pageTools.capture.save': 'Save…',
  'pageTools.capture.visible': 'Copy visible part',
  'pageTools.capture.fullPage': 'Save full page…',
  'pageTools.capture.close': 'Close',
  'pageTools.capture.copied': 'Screenshot copied',
  'pageTools.capture.saved': 'Screenshot saved',
  'pageTools.capture.failed': 'The screenshot couldn’t be taken.',
  'pageTools.capture.trimmed': 'The page is very long, so it stops after {height} pixels.',
  'pageTools.color.label': 'Pick a colour',
  'pageTools.color.hint': 'Click to copy a colour. Shift-click copies it as rgb().',
  'pageTools.color.copied': 'Copied {color}',
  'pageTools.command.screenshot': 'Take a screenshot of this page',
  'pageTools.command.color': 'Pick a colour from this page',
  'pageTools.command.subtitle': 'Page tools',
} as const
