/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// English strings for Settings › Features (ST-70 to ST-75): the AI switch,
// the built-in tools, a page whose feature is off, and setup's first choice.
export const features = {
  'features.page.title': 'Features',
  'features.page.description': 'Choose what {brand} runs. A feature that’s off is gone, not just hidden: nothing of it runs, and turning it back on brings back everything you had.',

  // The AI section (ST-71, ST-72).
  'features.ai.section': 'Companion and AI',
  'features.ai.switch': 'Companion and AI',
  'features.ai.description': 'Your companion and everything that uses a model: chats, routines, skills, connectors, memory, meeting summaries and Ask on pages. Off, {brand} is a browser that sends nothing to a model.',
  'features.ai.offNote': 'AI is off. Nothing is sent to a model, and your chats, routines and settings wait here for when you turn it back on.',
  'features.ai.offNoModel': 'AI is off in Settings › Features, so nothing is sent to a model. Turn it on there first.',
  'features.ai.offTitle': 'Turn off AI?',
  'features.ai.offIntro': 'Until you turn it back on, these go:',
  'features.ai.off.panel': 'The companion panel, chats and the Chats section',
  'features.ai.off.ask': 'Ask and Explain on pages, in the address bar and on a new tab',
  'features.ai.off.routines': 'Routines (they pause and keep their times), skills and connectors',
  'features.ai.off.more': 'Memory, meeting summaries, quick decisions and voice commands',
  'features.ai.offKept': 'Nothing is deleted. Translation and transcription on this computer keep working.',
  'features.ai.offConfirm': 'Turn off AI',
  'features.ai.memory': 'Memory',
  'features.ai.memory.description': 'Your companion remembers what matters to you, for new chats. See and change what it knows in Settings › Memory.',
  'features.ai.tips': 'Tips while a chat works',
  'features.ai.tips.description': 'Short tips about what your companion can do, while it works on a reply.',
  'features.ai.model': 'Model and key',
  'features.ai.model.description': 'Which model your companion uses, and the key or account it runs on.',

  // The built-in tools (ST-73, ST-74).
  'features.tools.section': 'Built-in tools',
  'features.meetings': 'Meetings',
  'features.meetings.description': 'Offers to take notes when a call starts, records and transcribes on this computer, and keeps your meeting notes. Off, nothing listens for calls.',
  'features.voice': 'Voice',
  'features.voice.description': 'Talk to your companion, read replies aloud and rewrite text by voice. Each part has its own switch.',
  'features.phone': 'Your phone',
  'features.phone.description': 'Link a phone to {brand} on this computer. Nothing runs until you pair one.',
  'features.packs': 'Packs and extensions',
  'features.packs.description': 'The apps, tools and themes you added, and your Chrome extensions. Each one has its own switch.',
  'features.privacy': 'Privacy protections',
  'features.privacy.description': 'Ad and tracker blocking, hidden cookie banners, fingerprinting protection and more. On from the start.',
  'features.open': 'Open',
  'features.managed': 'Your organisation sets this, so it can’t be changed here.',

  // A page whose feature is off (ST-75).
  'features.off.ai.title': 'AI is off',
  'features.off.ai.description': 'Chats, routines, skills and connectors belong to AI, which is turned off in Settings › Features. Turn it on to use them again; nothing was deleted.',
  'features.off.meetings.title': 'Meetings are off',
  'features.off.meetings.description': 'Meetings are turned off in Settings › Features, so nothing listens for calls. Turn them on to take notes and see your meetings again; nothing was deleted.',
  'features.off.turnOn': 'Turn on',
  'features.off.settings': 'Open Settings › Features',
  'features.off.managed': 'Your organisation has turned this off for {brand}. Ask your IT team if you need it.',
  // ST-77: an off feature's row in the sidebar's More menu.
  'features.offered.description': 'Off · open to turn on',

  // Setup's last step (ON-19): the browser on its own.
  'features.welcome.justBrowser': 'Just the browser',
  'features.welcome.justBrowserHint': 'Turns AI off. You can turn it on any time in Settings › Features.',
  'features.welcome.openBrowser': 'Open the browser',
  'features.welcome.aiOff': 'AI is off, so {brand} is just the browser. You can turn it on any time in Settings › Features.',
  'features.welcome.aiOffManaged': 'Your organisation has turned AI off, so {brand} is just the browser.',
} as const
