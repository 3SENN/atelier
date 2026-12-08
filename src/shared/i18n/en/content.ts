/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Edit mode and notes' English strings (docs/studio.md › Edit mode and notes,
// ED-01 to ED-06): an app's content in its Content sheet, on its pack's page
// and in the Studio; the edit bar and the overlay on the app; notes and what
// goes to the companion.
export const content = {
  'content.companion': 'your companion',

  // The Content sheet and the fields in it
  'content.sheet.title': 'Content of {app}',
  'content.sheet.intro': 'Text, pictures and choices {app} lets you change. Your changes stay on this computer and survive updates.',
  'content.sheet.introDraft': 'What {app} starts with. A change here is a change to the draft, one step in its history.',
  'content.sheet.done': 'Done',
  'content.sheet.resetAll': 'Reset all',
  'content.sheet.empty': '{app} has nothing you can change here.',
  'content.field.reset': 'Reset',
  'content.field.changed': 'Changed',
  'content.field.on': 'On',
  'content.field.off': 'Off',
  'content.field.saved': 'Saved',
  'content.image.pick': 'Choose a picture…',
  'content.image.change': 'Change picture…',
  'content.image.remove': 'Remove picture',
  'content.image.none': 'No picture',
  'content.list.add': 'Add',
  'content.list.placeholder': 'New item',
  'content.list.remove': 'Remove “{item}”',
  'content.list.up': 'Move “{item}” up',

  // A pack's page and the Studio
  'content.section.title': 'Content',
  'content.section.intro': 'Text, pictures and choices you can change without touching the code.',
  'content.section.edit': 'Edit in the app',
  'content.section.open': 'Change…',
  'content.section.changed': '{n, plural, one {# change of yours} other {# changes of yours}}',
  'content.section.fields': '{n, plural, one {# field} other {# fields}}',
  'content.studio.tab': 'Content',
  'content.studio.edit': 'Edit in the app',
  'content.studio.note': 'Leave notes',
  'content.studio.none': 'This draft has no content fields yet. Ask {companion} to make its text and pictures editable, or add “content” to an app in pack.json.',
  'content.notes.title': 'Notes',
  'content.notes.empty': 'Leave notes on the running app: click where something should change and say what. They go to {companion} together, with pictures of where they are.',
  'content.notes.send': 'Send to {companion}',
  'content.notes.clear': 'Clear sent',
  'content.notes.remove': 'Remove note {n}',
  'content.notes.state.open': 'Not sent',
  'content.notes.state.sent': 'Sent',
  'content.notes.state.done': 'Done',
  'content.notes.sentCount': '{n, plural, one {# note sent} other {# notes sent}}',

  // The edit bar over the app's tab
  'content.bar.label': 'Edit mode',
  'content.bar.editing': 'Editing {app}',
  'content.bar.noting': 'Notes on {app}',
  'content.bar.hintEdit': 'Click text to change it, or anything else to ask about it.',
  'content.bar.hintEditNoAsk': 'Click text to change it.',
  'content.bar.hintNote': 'Click where something should change.',
  'content.bar.edit': 'Edit',
  'content.bar.notes': 'Notes',
  'content.bar.content': 'Content…',
  'content.bar.send': 'Send to {companion}',
  'content.bar.count': '{n, plural, one {# note} other {# notes}}',
  'content.bar.done': 'Done',

  // The overlay on the app
  'content.overlay.code': 'This part is the app’s code, not its content.',
  'content.overlay.askPlaceholder': 'What should change here?',
  'content.overlay.ask': 'Ask {companion}',
  'content.overlay.asked': 'Sent to {companion}.',
  'content.overlay.notePlaceholder': 'What should change here?',
  'content.overlay.noteSave': 'Save note',
  'content.overlay.noteDelete': 'Delete',
  'content.overlay.sent': 'With {companion}',
  'content.overlay.done': 'Done',
  'content.overlay.failed': 'That didn’t work.',

  // The right-click menu on an app
  'content.menu.edit': 'Edit this app',
  'content.menu.notes': 'Leave notes',
  'content.menu.stop': 'Stop editing',

  // Share
  'content.share.include': 'Include my content',
  'content.share.includeHint': 'Your text and pictures go in the file as what it starts with.',

  // What goes to the companion
  'content.ask.whole': 'The whole app',
  'content.ask.crop': 'The spot it is about',
  'content.ask.message': 'In {app}, about {element} (at {path}): {text}\n\nThe pictures show the whole app and that spot.',
  'content.ask.messageEmpty': 'In {app}, look at {element} (at {path}) and ask me what should change there.\n\nThe pictures show the whole app and that spot.',
  'content.notes.whole': 'The app, with numbered pins where the notes are',
  'content.notes.crop': 'Around note {n}',
  'content.notes.item': '{n}. {text} (on {element})',
  'content.notes.message': 'Notes on {app}, numbered as the pins in the first picture:\n{list}\n\nChange the draft to match them, then tell me what you did.',

  // Errors
  'content.error.noField': 'That field isn’t in this app any more.',
  'content.error.value': '{field}: {problem}',
  'content.error.resetDraft': 'A draft’s content is what it starts with: change it, or go back in its history.',
  'content.error.tooBig': 'That picture is bigger than {mb} MB.',
  'content.error.noApp': 'Edit mode works on an app’s own tab.',
  'content.error.noAi': 'Asking needs the companion.',
  'content.error.tooManyNotes': 'Up to {count} notes at a time: send these first.',
  'content.pick.title': 'A picture for {field}',
  'content.pick.filter': 'Pictures',
} as const
