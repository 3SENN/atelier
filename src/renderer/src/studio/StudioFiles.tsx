/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Studio's Files (docs/studio.md › Files): every file of the draft, the
// manifest first; a text file opens for editing, a picture shows. An edit
// by hand is a change like the companion's (by "You"), and the companion
// hears of it on its next turn.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement } from 'react'
import { FilePlus2, FileText, FileImage, File as FileIcon, MoreHorizontal, Upload } from 'lucide-react'
import { PACK_MANIFEST_FILE } from '@shared/packs'
import type { StudioDraftView, StudioFileEntry } from '@shared/studio'
import { call, errorText, formatBytes } from '../api'
import { useT } from '../i18n/useT'
import { Button, EmptyState, IconButton, InlineRename, SkeletonRows, cx, isMac, showMenu, toast, useConfirm } from '../ui'
import { useStudioData } from './useStudio'

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i

function iconFor(entry: StudioFileEntry): ReactElement {
  if (IMAGE.test(entry.path)) return <FileImage aria-hidden="true" />
  return entry.text ? <FileText aria-hidden="true" /> : <FileIcon aria-hidden="true" />
}

const folderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

export function StudioFiles({ view, focus }: { view: StudioDraftView; focus: string | null }): ReactElement {
  const t = useT()
  const list = useStudioData(view.id, (id) => call('studio', 'files', id))
  const [selected, setSelected] = useState<string | null>(focus)
  const [creating, setCreating] = useState(false)
  const files = list.data ?? []

  // The picked file went (deleted or moved): show the first one instead.
  useEffect(() => {
    if (!list.data) return
    if (!selected || !list.data.some((f) => f.path === selected)) setSelected(list.data[0]?.path ?? null)
  }, [list.data, selected])

  const add = async (): Promise<void> => {
    try {
      const paths = await call('studio', 'addFiles', view.id, selected ? folderOf(selected) : '')
      if (paths.length === 0) return
      toast.show({ message: t('studio.files.added', { count: paths.length }) })
      setSelected(paths[0] ?? null)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    }
  }

  return (
    <div className="studio-split">
      <div className="studio-split__list">
        <div className="studio-toolbar">
          <Button size="sm" variant="ghost" icon={<FilePlus2 />} onClick={() => setCreating(true)}>
            {t('studio.files.new')}
          </Button>
          <Button size="sm" variant="ghost" icon={<Upload />} onClick={() => void add()}>
            {t('studio.files.add')}
          </Button>
        </div>
        {creating && (
          <NewFile
            folder={selected ? folderOf(selected) : ''}
            onDone={(path) => {
              setCreating(false)
              if (path) setSelected(path)
            }}
            draftId={view.id}
          />
        )}
        {list.error && !list.data ? (
          <p className="studio-error">{list.error}</p>
        ) : !list.data ? (
          <SkeletonRows rows={5} />
        ) : (
          <ul className="studio-files" aria-label={t('studio.files.list', { name: view.name })}>
            {files.map((f) => {
              const folder = folderOf(f.path)
              return (
                <li key={f.path}>
                  <button type="button" className={cx('studio-file', f.path === selected && 'studio-file--on')} aria-current={f.path === selected ? 'true' : undefined} onClick={() => setSelected(f.path)} title={f.path}>
                    {iconFor(f)}
                    <span className="studio-file__name">
                      {folder && <span className="studio-file__folder">{folder}/</span>}
                      {f.path.slice(folder ? folder.length + 1 : 0)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {list.data && <p className="studio-foot">{t('studio.files.count', { count: files.length })}</p>}
      </div>
      <div className="studio-split__main">{selected ? <FileView key={selected} draftId={view.id} path={selected} onMoved={setSelected} /> : <EmptyState compact title={t('studio.files.pick')} />}</div>
    </div>
  )
}

function NewFile({ draftId, folder, onDone }: { draftId: string; folder: string; onDone(path: string | null): void }): ReactElement {
  const t = useT()
  const [value, setValue] = useState(folder ? `${folder}/` : '')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    const path = value.trim().replace(/^\/+/, '')
    if (!path || path.endsWith('/')) return
    setBusy(true)
    try {
      await call('studio', 'writeFile', draftId, path, '')
      onDone(path)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
      setBusy(false)
    }
  }
  return (
    <form className="studio-new" onSubmit={(e) => void submit(e)}>
      <input
        className="studio-input"
        // The field opens on purpose, from New file.
        autoFocus
        value={value}
        placeholder={t('studio.files.newPlaceholder')}
        aria-label={t('studio.files.new')}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), onDone(null))}
      />
      <Button size="sm" variant="primary" type="submit" loading={busy}>
        {t('studio.files.newCreate')}
      </Button>
    </form>
  )
}

/** One file: an editor for text, the picture for an image, a note for anything else. */
function FileView({ draftId, path, onMoved }: { draftId: string; path: string; onMoved(path: string): void }): ReactElement {
  const t = useT()
  const confirm = useConfirm()
  const file = useStudioData(draftId, (id) => call('studio', 'readFile', id, path), [path])
  // What you typed, and the version it started from (to see the file changed meanwhile).
  const [edit, setEdit] = useState<{ base: string; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const data = file.data
  const dirty = edit !== null && edit.text !== edit.base
  const stale = dirty && data?.text != null && data.text !== edit.base

  const save = async (): Promise<void> => {
    if (!edit || saving) return
    setSaving(true)
    try {
      await call('studio', 'writeFile', draftId, path, edit.text)
      await file.reload()
      setEdit(null)
      toast.show({ message: t('studio.files.saved') })
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setSaving(false)
    }
  }
  const more = async (anchor: HTMLElement): Promise<void> => {
    const manifest = path === PACK_MANIFEST_FILE
    const choice = await showMenu(
      [
        { id: 'rename', label: t('studio.files.rename'), enabled: !manifest },
        { id: 'delete', label: t('studio.files.delete'), enabled: !manifest, danger: true },
      ],
      anchor,
    )
    if (choice === 'rename') setRenaming(true)
    else if (choice === 'delete' && (await confirm({ title: t('studio.files.deleteTitle', { path }), message: t('studio.files.deleteMessage'), destructive: true }))) {
      await call('studio', 'deleteFile', draftId, path).catch((err: unknown) => toast.show({ tone: 'error', message: errorText(err) }))
    }
  }

  return (
    <div className="studio-file-view">
      <div className="studio-file-view__head">
        <InlineRename
          className="studio-file-view__path"
          value={path}
          label={t('studio.files.renameLabel', { path })}
          editing={renaming}
          onEditingChange={setRenaming}
          activation="none"
          maxLength={200}
          onCommit={async (next) => {
            try {
              await call('studio', 'moveFile', draftId, path, next)
              onMoved(next)
            } catch (err) {
              toast.show({ tone: 'error', message: errorText(err) })
              throw err
            }
          }}
        />
        {data && <span className="studio-muted">{formatBytes(data.bytes)}</span>}
        {dirty && <span className="studio-unsaved">{t('studio.files.unsaved')}</span>}
        <IconButton size="sm" label={t('studio.files.more', { path })} icon={<MoreHorizontal />} aria-haspopup="menu" onClick={(e) => void more(e.currentTarget)} />
      </div>
      {path === PACK_MANIFEST_FILE && <p className="studio-muted studio-small">{t('studio.files.manifestHint')}</p>}
      {stale && (
        <div className="studio-note" role="status">
          <span>{t('studio.files.changedMeanwhile')}</span>
          <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
            {t('studio.files.loadNew')}
          </Button>
        </div>
      )}
      {file.error && !data ? (
        <p className="studio-error">{file.error}</p>
      ) : !data ? (
        <SkeletonRows rows={8} />
      ) : data.text !== null ? (
        <>
          <CodeEditor
            label={t('studio.files.editor', { path })}
            value={edit ? edit.text : data.text}
            onChange={(text) =>
              setEdit((e) => {
                const base = e?.base ?? data.text ?? ''
                return text === base ? null : { base, text }
              })
            }
            onSave={() => void save()}
          />
          <div className="studio-file-view__foot">
            <Button size="sm" variant="ghost" disabled={!dirty || saving} onClick={() => setEdit(null)}>
              {t('studio.files.discard')}
            </Button>
            <Button size="sm" variant="primary" disabled={!dirty} loading={saving} onClick={() => void save()} title={isMac ? '⌘S' : 'Ctrl+S'}>
              {t('studio.files.save')}
            </Button>
          </div>
        </>
      ) : data.image ? (
        <div className="studio-image">
          <img src={data.image} alt={path} />
        </div>
      ) : (
        <EmptyState compact title={data.bytes > 1024 * 1024 ? t('studio.files.tooBig') : t('studio.files.notText')} description={formatBytes(data.bytes)} />
      )}
    </div>
  )
}

/** A plain code field with line numbers; ⌘S / Ctrl+S saves. */
function CodeEditor({ value, onChange, onSave, label }: { value: string; onChange(text: string): void; onSave(): void; label: string }): ReactElement {
  const gutter = useRef<HTMLPreElement>(null)
  const lines = value.split('\n').length
  const numbers = Array.from({ length: lines }, (_, i) => i + 1).join('\n')
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault()
      onSave()
    }
  }
  return (
    <div className="studio-editor">
      <pre ref={gutter} className="studio-editor__gutter" aria-hidden="true">
        {numbers}
      </pre>
      <textarea
        className="studio-editor__text"
        aria-label={label}
        value={value}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        wrap="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onScroll={(e) => {
          if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop
        }}
      />
    </div>
  )
}
