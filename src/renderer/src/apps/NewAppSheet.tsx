/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The New app flow: describe the app, and Atelier opens a chat with
// its own build brief so the companion builds it with build_app; the draft
// comes back as a preview card to save. With project folders on and new
// chats on Claude Code (src/shared/projects.ts), it may build in a project
// folder instead: Atelier makes the folder from a template, and the app runs
// in the Studio beside the chat while Claude Code works in the folder.
import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { FolderOpen, Sparkles } from 'lucide-react'
import { isFlagOn } from '@shared/flags'
import { projectsOffered, type ProjectTemplate } from '@shared/projects'
import { call, errorText } from '../api'
import { useSettingsView } from '../chat/hooks'
import { t } from '../i18n/useT'
import { Field, TextInput } from '../settings/kit'
import { openStudio } from '../studio/useStudio'
import { Button, SegmentedControl, Sheet } from '../ui'
import '../settings/settings.css'
import './platform.css'

const IDEAS = ['platform.apps.new.idea1', 'platform.apps.new.idea2', 'platform.apps.new.idea3', 'platform.apps.new.idea4'] as const

export function NewAppSheet({ open, onClose }: { open: boolean; onClose(chatId: string | null): void }): ReactElement | null {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const starting = useRef(false)
  const id = useId()
  const settings = useSettingsView()
  const offered = projectsOffered(settings)
  const [where, setWhere] = useState<'app' | 'folder'>('app')
  const [template, setTemplate] = useState<ProjectTemplate>('react')
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const [fallback, setFallback] = useState('')
  const [npmMissing, setNpmMissing] = useState(false)
  const inFolder = offered && where === 'folder'

  useEffect(() => {
    if (!open) return
    setText('')
    setError(null)
    setBusy(false)
    setWhere('app')
    setName('')
    setChosen(null)
  }, [open])

  // The folder it gets unless one is chosen: ~/Atelier Projects/<name>, named from the description while the name is empty (as start does).
  const described = name.trim() ? '' : text.trim().slice(0, 300)
  useEffect(() => {
    if (!inFolder) return
    let live = true
    const timer = setTimeout(() => {
      call('projectFolders', 'defaultFolder', name.trim(), described).then((dir) => live && setFallback(dir), () => undefined)
    }, 150)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [inFolder, name, described])

  // A Vite project needs npm on this computer: say so before it starts, without stopping it.
  useEffect(() => {
    if (!inFolder || template !== 'vite') return setNpmMissing(false)
    let live = true
    call('claudeCode', 'toolchain').then((found) => live && setNpmMissing(found.npm === null), () => undefined)
    return () => {
      live = false
    }
  }, [inFolder, template])

  const chooseFolder = async (): Promise<void> => {
    try {
      const dir = await call('projectFolders', 'chooseFolder')
      if (dir) setChosen(dir)
    } catch (err) {
      setError(errorText(err))
    }
  }

  const start = async (): Promise<void> => {
    // One start at a time: a second click, or ⌘↩ again, while the first is on its way would make a second app.
    if (starting.current) return
    const description = text.trim()
    if (!description) {
      setError(t('platform.apps.new.empty'))
      field.current?.focus()
      return
    }
    starting.current = true
    setBusy(true)
    setError(null)
    try {
      if (inFolder) {
        const started = await call('projectFolders', 'start', { description, template, ...(name.trim() ? { name: name.trim() } : {}), folder: chosen })
        // The app runs beside its chat in the Studio (or the chat opens alone while there is nothing to show yet).
        await openStudio(started.packId)
        onClose(started.chatId)
        return
      }
      // The builder (React, a starter, the Studio, permissions such as links); a quick one-page app only while it's switched off.
      const chatId = isFlagOn(settings.flags ?? {}, 'pack-builder') ? await call('packs', 'startAppBuild', description) : await call('apps', 'startBuild', description)
      onClose(chatId)
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    } finally {
      starting.current = false
    }
  }

  return (
    <Sheet
      open={open}
      onClose={() => onClose(null)}
      title={t('platform.apps.new.title')}
      description={t('platform.apps.new.description')}
      initialFocus={field}
      footer={
        <>
          <Button onClick={() => onClose(null)}>{t('platform.common.cancel')}</Button>
          <Button variant="primary" icon={<Sparkles />} loading={busy} onClick={() => void start()}>
            {t('platform.apps.new.start')}
          </Button>
        </>
      }
    >
      <div className="pl-stack">
        {offered && (
          <Field label={t('projects.new.where')} hint={where === 'folder' ? t('projects.new.inFolderHint') : t('projects.new.inAppHint')}>
            <SegmentedControl<'app' | 'folder'>
              label={t('projects.new.where')}
              value={where}
              onChange={setWhere}
              options={[
                { value: 'app', label: t('projects.new.inApp') },
                { value: 'folder', label: t('projects.new.inFolder'), icon: <FolderOpen size={14} /> },
              ]}
            />
          </Field>
        )}
        {inFolder && (
          <>
            <Field label={t('projects.new.template')} hint={template === 'vite' ? `${t('projects.new.viteHint')} ${t('projects.new.npmScripts')}` : t('projects.new.reactHint')} error={npmMissing ? t('projects.new.npmMissing') : null}>
              <SegmentedControl<ProjectTemplate>
                label={t('projects.new.template')}
                value={template}
                onChange={setTemplate}
                options={[
                  { value: 'react', label: t('projects.new.react') },
                  { value: 'vite', label: t('projects.new.vite') },
                ]}
              />
            </Field>
            <Field label={t('projects.new.name')} htmlFor={`${id}-name`}>
              <TextInput id={`${id}-name`} value={name} maxLength={80} placeholder={t('projects.new.namePlaceholder')} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label={t('projects.new.folder')} hint={t('projects.new.folderHint')}>
              <div className="sp-field__row">
                <code className="pl-path" title={chosen ?? fallback}>
                  {chosen ?? fallback}
                </code>
                <Button size="sm" variant="secondary" onClick={() => void chooseFolder()}>
                  {t('projects.new.choose')}
                </Button>
                {chosen && (
                  <Button size="sm" variant="ghost" onClick={() => setChosen(null)}>
                    {t('projects.new.useDefault')}
                  </Button>
                )}
              </div>
            </Field>
          </>
        )}
        <Field label={t('platform.apps.new.field')} hint={t('platform.apps.new.hint')} error={error} htmlFor={id}>
          <textarea
            id={id}
            ref={field}
            className="sp-textarea"
            rows={5}
            value={text}
            maxLength={10_000}
            aria-invalid={error !== null || undefined}
            placeholder={t('platform.apps.new.placeholder')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                if (!e.repeat) void start()
              }
            }}
          />
        </Field>
        <div>
          <p className="pl-section-title">{t('platform.apps.new.ideas')}</p>
          <ul className="pl-ideas">
            {IDEAS.map((key) => (
              <li key={key}>
                <button type="button" className="pl-idea" onClick={() => setText(t(key))}>
                  {t(key)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Sheet>
  )
}
