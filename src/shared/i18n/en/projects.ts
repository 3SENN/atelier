/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Project folders (src/shared/projects.ts): New app's "Build in a project folder" and main's messages.
export const projects = {
  'projects.error.off': 'Project folders are off, or new chats don’t run on Claude Code. Turn them on in Settings › Model and key.',
  'projects.error.empty': 'Say what to build first.',
  'projects.error.folder': 'Choose the project folder by its full path.',
  'projects.error.notProject': 'This draft isn’t built in a project folder.',
  'projects.error.gone': 'The project folder isn’t there any more: {dir}',
  'projects.chat.message': 'Build this in my project folder: {description}',
  'projects.chat.context': 'The project folder is {dir}. It runs as the draft "{id}" beside this chat. Read CLAUDE.md in the folder first.',
  'projects.folder.pick': 'Choose a project folder',
  'projects.new.where': 'Where to build',
  'projects.new.inApp': 'In {brand}',
  'projects.new.inAppHint': 'Your companion builds it as a draft.',
  'projects.new.inFolder': 'Build in a project folder',
  'projects.new.inFolderHint': 'Claude Code edits files and runs commands in a folder on this computer.',
  'projects.new.template': 'Template',
  'projects.new.react': '{brand} React',
  'projects.new.reactHint': 'React and Tailwind, run by {brand} itself. No npm needed.',
  'projects.new.vite': 'Vite project',
  'projects.new.viteHint': 'An npm project. You or Claude Code run npm install; {brand} never does.',
  'projects.new.npmMissing': 'npm wasn’t found on this computer. A Vite project needs it.',
  'projects.new.npmScripts': 'Packages run their own install scripts when npm installs them. Add only packages you trust.',
  'projects.new.name': 'Name',
  'projects.new.namePlaceholder': 'My app',
  'projects.new.folder': 'Folder',
  'projects.new.choose': 'Choose…',
  'projects.new.useDefault': 'Use the default',
  'projects.new.folderHint': 'An empty folder gets the template; a folder with an atelier-pack.json is opened as it is.',
  // A project draft in the Studio: Pack it, Show folder, and Files read-only.
  'projects.studio.packIt': 'Pack it…',
  'projects.studio.packItHint': 'Copies the folder’s files into the draft by the pack rules, then opens Install and Share',
  'projects.studio.left': '{count, plural, one {# file was left out} other {# files were left out}}: {first}',
  'projects.studio.reveal': 'Show folder',
  'projects.studio.readOnly': 'This app lives in a folder: edit it there, or ask the companion.',
} as const
