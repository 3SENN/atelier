/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A pack's content (docs/studio.md › Edit mode and notes). On an installed
// pack's page: each app with fields, Edit in the app and Change… (the Content
// sheet). In the Studio's Content section: Edit in the app and Leave notes on
// the running draft, its notes with Send to …, and every app's fields inline.
import { useState, type ReactElement } from 'react'
import { MessageSquarePlus, PencilLine, Send, X } from 'lucide-react'
import type { PackContentView, PackNote } from '@shared/packContent'
import { call, errorText } from '../../api'
import { useT } from '../../i18n/useT'
import { Badge, Button, IconButton, useToast } from '../../ui'
import { ContentFields } from './ContentFields'
import { ContentSheet } from './ContentSheet'
import { useContent, useNotes } from './useContent'
import './content.css'

/** An installed pack's Content block on its page; nothing when no app has fields. */
export function PackContent({ packId, enabled }: { packId: string; enabled: boolean }): ReactElement | null {
  const t = useT()
  const toast = useToast()
  const { view } = useContent(packId, false)
  const [open, setOpen] = useState<string | null>(null)
  if (!view || view.apps.length === 0) return null
  const edit = (): void => void call('packContent', 'edit', packId, false, 'edit').catch((err: unknown) => toast.show({ tone: 'error', message: errorText(err) }))
  return (
    <section className="pk-block" aria-label={t('content.section.title')}>
      <h4 className="pk-block__title">{t('content.section.title')}</h4>
      <p className="pk-muted pk-small">{t('content.section.intro')}</p>
      <ul className="pk-things">
        {view.apps.map((app) => {
          const changed = app.fields.filter((f) => f.changed).length
          return (
            <li key={app.appId} className="pk-thing ct-app" data-app={app.appId}>
              <span className="ct-app__text">
                <span className="ct-app__name">{app.name}</span>
                <span className="pk-thing__kind">
                  {t('content.section.fields', { n: app.fields.length })}
                  {changed > 0 && ` · ${t('content.section.changed', { n: changed })}`}
                </span>
              </span>
              <Button size="sm" variant="ghost" icon={<PencilLine size={14} />} disabled={!enabled} onClick={edit}>
                {t('content.section.edit')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setOpen(app.appId)}>
                {t('content.section.open')}
              </Button>
            </li>
          )
        })}
      </ul>
      {open && <ContentSheet packId={packId} draft={false} appId={open} fieldId={null} onClose={() => setOpen(null)} />}
    </section>
  )
}

/** The Studio's Content section: edit mode and notes on the running draft, then its fields. */
export function StudioContent({ packId, showable, readOnly = false }: { packId: string; showable: boolean; readOnly?: boolean }): ReactElement {
  const t = useT()
  const toast = useToast()
  const { view, setView } = useContent(packId, true)
  const fail = (err: unknown): void => void toast.show({ tone: 'error', message: errorText(err) })
  const start = (mode: 'edit' | 'note'): void => void call('packContent', 'edit', packId, true, mode).catch(fail)
  return (
    <div className="ct-studio">
      {showable && (
        <div className="ct-studio__actions">
          {!readOnly && (
            <Button size="sm" variant="secondary" icon={<PencilLine size={14} />} onClick={() => start('edit')}>
              {t('content.studio.edit')}
            </Button>
          )}
          {(view?.canAsk ?? true) && (
            <Button size="sm" variant="secondary" icon={<MessageSquarePlus size={14} />} onClick={() => start('note')}>
              {t('content.studio.note')}
            </Button>
          )}
        </div>
      )}
      {view && view.canAsk && <DraftNotes packId={packId} view={view} />}
      {view && view.apps.length === 0 && <p className="pk-muted pk-small">{t('content.studio.none', { companion: view.companion })}</p>}
      {/* A project's draft is its folder's copy: its content changes there (notes to the companion still go). */}
      {readOnly && view && view.apps.length > 0 && <p className="pk-muted pk-small">{t('projects.studio.readOnly')}</p>}
      {!readOnly && view?.apps.map((app) => (
        <section key={app.appId} className="ct-studio__app" aria-label={app.name}>
          {view.apps.length > 1 && <h4 className="pk-block__title">{app.name}</h4>}
          <ContentFields packId={packId} draft app={app} onView={setView} />
        </section>
      ))}
    </div>
  )
}

function DraftNotes({ packId, view }: { packId: string; view: PackContentView }): ReactElement {
  const t = useT()
  const toast = useToast()
  const { notes, setNotes } = useNotes(packId)
  const [sending, setSending] = useState(false)
  const open = notes.filter((n) => n.state === 'open').length
  const settled = notes.some((n) => n.state !== 'open')
  const send = async (): Promise<void> => {
    setSending(true)
    try {
      const sent = await call('packContent', 'sendNotes', packId)
      if (sent > 0) toast.show({ message: t('content.notes.sentCount', { n: sent }) })
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setSending(false)
    }
  }
  return (
    <section className="ct-notes" aria-label={t('content.notes.title')}>
      <div className="ct-notes__head">
        <h4 className="pk-block__title">{t('content.notes.title')}</h4>
        {settled && (
          <Button size="sm" variant="ghost" onClick={() => void call('packContent', 'clearNotes', packId).then(setNotes, () => undefined)}>
            {t('content.notes.clear')}
          </Button>
        )}
        {open > 0 && (
          <Button size="sm" variant="primary" icon={<Send size={14} />} loading={sending} onClick={() => void send()}>
            {t('content.notes.send', { companion: view.companion })}
          </Button>
        )}
      </div>
      {notes.length === 0 ? (
        <p className="pk-muted pk-small">{t('content.notes.empty', { companion: view.companion })}</p>
      ) : (
        <ol className="ct-notes__list">
          {notes.map((note) => (
            <NoteRow key={note.n} note={note} onRemove={() => void call('packContent', 'removeNote', packId, note.n).then(setNotes, () => undefined)} />
          ))}
        </ol>
      )}
    </section>
  )
}

function NoteRow({ note, onRemove }: { note: PackNote; onRemove(): void }): ReactElement {
  const t = useT()
  return (
    <li className="ct-note" data-state={note.state}>
      <span className="ct-note__pin" aria-hidden>
        {note.n}
      </span>
      <span className="ct-note__text">
        <span>{note.text}</span>
        <span className="pk-thing__kind">{note.element}</span>
      </span>
      <Badge tone={note.state === 'done' ? 'success' : note.state === 'sent' ? 'info' : 'neutral'}>{t(`content.notes.state.${note.state}`)}</Badge>
      {note.state === 'open' && <IconButton size="sm" variant="ghost" icon={<X size={14} />} label={t('content.notes.remove', { n: note.n })} onClick={onRemove} />}
    </li>
  )
}
