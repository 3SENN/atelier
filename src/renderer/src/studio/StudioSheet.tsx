/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Studio sheet (docs/studio.md › The Studio): a draft's Files, Changes
// and Checks beside its Creator chat, with Show the app, Install… and the
// rest in ⋯. A draft built in a project folder has Pack it… and Show folder
// instead, and its Files are read-only (the folder is where it's edited); a
// draft built here moves into one with ⋯ › Continue in a project folder…
// when its chat runs on Claude Code with project folders on. It reads the
// draft again on each 'studio' event, so what the companion writes shows as
// it lands.
import type { ReactElement } from 'react'
import { AppWindow, FolderOpen, MoreHorizontal, PackageCheck } from 'lucide-react'
import { packsPageUrl } from '@shared/packs'
import { moveOffered } from '@shared/projects'
import type { StudioDraftView } from '@shared/studio'
import { call, errorText } from '../api'
import { useSettingsView } from '../chat/hooks'
import { useChat } from '../chat/store'
import { useT } from '../i18n/useT'
import { Button, IconButton, Sheet, TabList, TabPanel, showMenu, toast, useConfirm } from '../ui'
import { StudioChanges } from './StudioChanges'
import { StudioChecks } from './StudioChecks'
import { StudioFiles } from './StudioFiles'
import { forgetUnsavedEdits, unsavedPaths } from './unsaved'
import { StudioState } from './StudioPill'
import { closeStudioSheet, openStudio, setStudioSection, useDraftProject, useStudioSheet, type StudioSection } from './useStudio'
import { PackConnections } from '../packs/connect/PackConnections'
import { StudioContent } from '../packs/content/PackContent'
import { useNotes } from '../packs/content/useContent'
import './studio.css'

const ID_PREFIX = 'studio-sheet'

/** The sheet for `chatId`'s draft; open while the Studio store says so. `held`: the app already shows beside the chat. */
export function StudioSheet({ chatId, view, held }: { chatId: string; view: StudioDraftView | null; held: boolean }): ReactElement | null {
  const t = useT()
  const confirm = useConfirm()
  const sheet = useStudioSheet()
  const { notes } = useNotes(view?.id ?? null)
  const project = useDraftProject(view?.id ?? '')
  // Continue in a project folder…: with project folders on, for a chat on Claude Code (main checks the same).
  const settings = useSettingsView()
  const engine = useChat(chatId).setup?.engine
  const open = sheet.chatId === chatId && view !== null
  if (!view) return null
  const openNotes = notes.filter((n) => n.state === 'open').length

  const fail = (err: unknown): void => void toast.show({ tone: 'error', message: errorText(err) })
  const install = (): void => {
    closeStudioSheet()
    // A fresh address each time, so the review opens again after it was closed.
    void call('pages', 'open', `${packsPageUrl({ draft: view.id, review: true })}&at=${Date.now()}`).catch(fail)
  }
  // A project's folder into its draft now, then the same review: Install and Share take it from there.
  const packIt = async (): Promise<void> => {
    try {
      const result = await call('projectFolders', 'packIt', view.id)
      if (result.problems.length > 0) toast.show({ tone: 'info', message: t('projects.studio.left', { count: result.problems.length, first: result.problems[0] ?? '' }) })
      install()
    } catch (err) {
      fail(err)
    }
  }
  // The folder picker opens in main, so the person picks and confirms there; the chat goes on in the folder from its next message.
  const moveToFolder = async (): Promise<void> => {
    // Edits typed in Files and not saved can't follow: the folder takes the draft as it is saved.
    const unsaved = unsavedPaths(view.id).length
    if (unsaved > 0) {
      const go = await confirm({ title: t('projects.studio.unsavedMove.title'), message: t('projects.studio.unsavedMove.message', { count: unsaved }), confirmLabel: t('projects.studio.unsavedMove.confirm'), destructive: true })
      if (!go) {
        setStudioSection('files')
        return
      }
    }
    const moved = await call('projectFolders', 'continueInFolder', view.id)
    if (moved) forgetUnsavedEdits(view.id)
    if (moved) toast.show({ tone: 'success', message: t('projects.studio.moved', { dir: moved.dir }) })
  }
  const more = async (anchor: HTMLElement): Promise<void> => {
    const broken = view.problems.length > 0
    const movable = !project && moveOffered(settings, engine)
    const choice = await showMenu(
      [
        { id: 'export', label: t('studio.bar.export'), enabled: !broken },
        // A project's draft is a copy of its folder: Show folder, on the bar, is the one to open.
        ...(project ? [] : [{ id: 'reveal', label: t('studio.bar.reveal') }]),
        ...(movable ? [{ id: 'folder', label: t('projects.studio.move') }] : []),
        { id: 'packs', label: t('studio.bar.packsPage') },
        { id: 'sep', label: '', type: 'separator' },
        { id: 'delete', label: t('studio.bar.delete'), danger: true },
      ],
      anchor,
    )
    try {
      if (choice === 'export') {
        if (await call('packs', 'exportPack', view.id, 'draft')) toast.show({ message: t('packs.exported') })
      } else if (choice === 'reveal') await call('packs', 'revealDraft', view.id)
      else if (choice === 'folder') await moveToFolder()
      else if (choice === 'packs') {
        closeStudioSheet()
        await call('pages', 'open', packsPageUrl({ draft: view.id }))
      } else if (choice === 'delete' && (await confirm({ title: t('packs.drafts.deleteTitle', { name: view.name }), message: t('packs.drafts.deleteMessage'), destructive: true }))) {
        closeStudioSheet()
        await call('packs', 'removeDraft', view.id)
      }
    } catch (err) {
      fail(err)
    }
  }

  const tabs = [
    { id: 'files', label: t('studio.bar.files') },
    { id: 'changes', label: t('studio.bar.changes'), badge: view.changes > 0 ? <span className="studio-count">{view.changes}</span> : undefined },
    { id: 'checks', label: t('studio.bar.checks'), badge: view.lastCheck && !view.lastCheck.ok ? <span className="studio-count studio-count--bad">!</span> : undefined },
    // Edit mode and notes (docs/studio.md › Edit mode and notes): its content fields, Edit in the app, Leave notes.
    { id: 'content', label: t('content.studio.tab'), badge: openNotes > 0 ? <span className="studio-count">{openNotes}</span> : undefined },
    // Connections (docs/studio.md › Connections): where its servers are and how far it reaches, once it reaches anything.
    ...(view.connects.connections > 0 || view.connects.hosts > 0 ? [{ id: 'connect', label: t('studio.bar.connect'), badge: view.connects.missing > 0 ? <span className="studio-count studio-count--bad">{view.connects.missing}</span> : undefined }] : []),
  ]
  const section = sheet.section === 'connect' && !tabs.some((tab) => tab.id === 'connect') ? 'files' : sheet.section

  return (
    <Sheet
      open={open}
      onClose={closeStudioSheet}
      size="lg"
      className="studio-sheet"
      title={
        <span className="studio-sheet__title">
          <span className="studio-sheet__name">{view.name}</span>
          {view.version && <span className="studio-sheet__version">{view.version}</span>}
          <StudioState view={view} />
        </span>
      }
      description={view.description ?? t('studio.sheet.description')}
    >
      <div className="studio-sheet__actions">
        {!held && view.showable && (
          <Button size="sm" variant="secondary" icon={<AppWindow />} title={t('studio.bar.showAppHint')} onClick={() => void openStudio(view.id).then(closeStudioSheet, fail)}>
            {t('studio.bar.showApp')}
          </Button>
        )}
        {project ? (
          <>
            <Button size="sm" variant="secondary" icon={<FolderOpen />} onClick={() => void call('projectFolders', 'reveal', view.id).catch(fail)}>
              {t('projects.studio.reveal')}
            </Button>
            <Button size="sm" variant="primary" icon={<PackageCheck />} title={t('projects.studio.packItHint')} onClick={() => void packIt()}>
              {t('projects.studio.packIt')}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="primary" icon={<PackageCheck />} disabled={view.problems.length > 0} onClick={install}>
            {view.installed ? t('studio.bar.update') : t('studio.bar.install')}
          </Button>
        )}
        <IconButton size="sm" label={t('studio.bar.more', { name: view.name })} icon={<MoreHorizontal />} aria-haspopup="menu" onClick={(e) => void more(e.currentTarget)} />
      </div>
      <TabList tabs={tabs} value={section} onChange={(id) => setStudioSection(id as StudioSection)} label={t('studio.sheet.sections')} idPrefix={ID_PREFIX} />
      <TabPanel idPrefix={ID_PREFIX} tabId={section} className="studio-sheet__panel">
        {section === 'files' ? (
          <StudioFiles view={view} focus={sheet.focus} readOnly={project !== null} />
        ) : section === 'changes' ? (
          <StudioChanges view={view} focus={sheet.focus} readOnly={project !== null} />
        ) : section === 'content' ? (
          <StudioContent packId={view.id} showable={view.showable} readOnly={project !== null} />
        ) : section === 'connect' ? (
          <div className="studio-connect">
            <PackConnections packId={view.id} draft showEmpty />
          </div>
        ) : (
          <StudioChecks view={view} />
        )}
      </TabPanel>
    </Sheet>
  )
}
