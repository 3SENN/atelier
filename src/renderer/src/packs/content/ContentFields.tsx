/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// An app's content fields (docs/studio.md › Edit mode and notes): one editor
// per type, each saved when it is done (text on leaving it or Enter, the rest
// at once), with Reset back to the author's value for an installed pack. In
// the Content sheet, on a pack's page and in the Studio.
import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { ArrowUp, ImageOff, ImagePlus, Plus, X } from 'lucide-react'
import { PACK_CONTENT_LIMITS, type PackContentApp, type PackContentFieldState, type PackContentValue, type PackContentView } from '@shared/packContent'
import { call, errorText } from '../../api'
import { useT } from '../../i18n/useT'
import { TextArea, TextInput } from '../../settings/kit'
import { Button, IconButton, Select, Switch, useToast } from '../../ui'

export interface ContentFieldsProps {
  packId: string
  draft: boolean
  app: PackContentApp
  /** The field to bring into view and focus (the overlay's click). */
  focus?: string | null
  onView(view: PackContentView): void
}

export function ContentFields({ packId, draft, app, focus = null, onView }: ContentFieldsProps): ReactElement {
  const t = useT()
  const toast = useToast()
  const save = async (fieldId: string, value: PackContentValue): Promise<void> => {
    try {
      onView(await call('packContent', 'set', packId, draft, app.appId, fieldId, value))
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    }
  }
  const reset = async (fieldId: string): Promise<void> => {
    try {
      onView(await call('packContent', 'reset', packId, draft, app.appId, fieldId))
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    }
  }
  const pick = async (fieldId: string): Promise<void> => {
    try {
      const next = await call('packContent', 'pickImage', packId, draft, app.appId, fieldId)
      if (next) onView(next)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    }
  }
  return (
    <div className="ct-fields">
      {app.fields.map((state) => (
        <ContentField key={state.field.id} state={state} draft={draft} focused={focus === state.field.id} onSave={(v) => save(state.field.id, v)} onReset={() => reset(state.field.id)} onPick={() => pick(state.field.id)} t={t} />
      ))}
    </div>
  )
}

interface FieldProps {
  state: PackContentFieldState
  draft: boolean
  focused: boolean
  onSave(value: PackContentValue): Promise<void>
  onReset(): Promise<void>
  onPick(): Promise<void>
  t: ReturnType<typeof useT>
}

function ContentField({ state, draft, focused, onSave, onReset, onPick, t }: FieldProps): ReactElement {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const { field } = state
  useEffect(() => {
    if (!focused || !ref.current) return
    ref.current.scrollIntoView({ block: 'center' })
    ref.current.querySelector<HTMLElement>('input, textarea, button, select, [role="switch"]')?.focus()
  }, [focused])
  const inline = field.type === 'switch'
  return (
    <div ref={ref} className="ct-field" data-type={field.type} data-focused={focused ? 'true' : undefined}>
      <div className="ct-field__head">
        <label className="ct-field__name" htmlFor={id}>
          {field.name}
        </label>
        {state.changed && <span className="ct-field__changed">{t('content.field.changed')}</span>}
        {!draft && state.changed && (
          <Button variant="ghost" size="sm" className="ct-field__reset" onClick={() => void onReset()}>
            {t('content.field.reset')}
          </Button>
        )}
        {inline && <Switch id={id} checked={state.value === true} aria-label={field.name} onChange={(on) => void onSave(on)} />}
      </div>
      {field.description && <p className="ct-field__description">{field.description}</p>}
      {!inline && <FieldEditor id={id} state={state} onSave={onSave} onPick={onPick} t={t} />}
    </div>
  )
}

function FieldEditor({ id, state, onSave, onPick, t }: { id: string; state: PackContentFieldState; onSave(value: PackContentValue): Promise<void>; onPick(): Promise<void>; t: ReturnType<typeof useT> }): ReactElement {
  const { field, value } = state
  switch (field.type) {
    case 'text':
    case 'link':
      return <TextEditor id={id} value={String(value)} max={field.type === 'text' ? PACK_CONTENT_LIMITS.textChars : PACK_CONTENT_LIMITS.linkChars} type={field.type === 'link' ? 'url' : 'text'} onSave={(v) => onSave(v)} />
    case 'longText':
      return <LongTextEditor id={id} value={String(value)} onSave={(v) => onSave(v)} />
    case 'number':
      return <NumberEditor id={id} value={typeof value === 'number' ? value : 0} min={field.min} max={field.max} step={field.step} onSave={(v) => onSave(v)} />
    case 'choice':
      return <Select id={id} aria-label={field.name} value={String(value)} options={(field.options ?? []).map((o) => ({ value: o, label: o }))} onChange={(v) => void onSave(v)} />
    case 'color':
      return <ColorEditor id={id} value={String(value)} onSave={(v) => onSave(v)} />
    case 'image':
      return <ImageEditor id={id} name={field.name} value={String(value)} preview={state.preview} onPick={onPick} onClear={() => onSave('')} t={t} />
    case 'list':
      return <ListEditor id={id} value={Array.isArray(value) ? value : []} onSave={(v) => onSave(v)} t={t} />
    case 'switch':
      return <></>
  }
}

/** A text box that saves when it is left or on Enter, and only a change. */
function TextEditor({ id, value, max, type, onSave }: { id: string; value: string; max: number; type: 'text' | 'url'; onSave(value: string): Promise<void> }): ReactElement {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = (): void => {
    if (draft !== value) void onSave(draft)
  }
  return (
    <TextInput
      id={id}
      type={type}
      value={draft}
      maxLength={max}
      spellCheck={type === 'text'}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') setDraft(value)
      }}
    />
  )
}

function LongTextEditor({ id, value, onSave }: { id: string; value: string; onSave(value: string): Promise<void> }): ReactElement {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <TextArea
      id={id}
      rows={4}
      value={draft}
      maxLength={PACK_CONTENT_LIMITS.longTextChars}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value) void onSave(draft)
      }}
    />
  )
}

function NumberEditor({ id, value, min, max, step, onSave }: { id: string; value: number; min?: number; max?: number; step?: number; onSave(value: number): Promise<void> }): ReactElement {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const n = Number(draft)
  const invalid = draft.trim() === '' || !Number.isFinite(n) || (min !== undefined && n < min) || (max !== undefined && n > max)
  const commit = (): void => {
    if (invalid) return setDraft(String(value))
    if (n !== value) void onSave(n)
  }
  return (
    <TextInput
      id={id}
      className="ct-number"
      type="number"
      inputMode="decimal"
      value={draft}
      min={min}
      max={max}
      step={step ?? 'any'}
      invalid={invalid}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
      }}
    />
  )
}

/** A swatch and its hex; saved a moment after the picker stops moving. */
function ColorEditor({ id, value, onSave }: { id: string; value: string; onSave(value: string): Promise<void> }): ReactElement {
  const [draft, setDraft] = useState(value)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => setDraft(value), [value])
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const later = (next: string): void => {
    setDraft(next)
    if (timer.current) clearTimeout(timer.current)
    if (!/^#[0-9a-f]{6}$/i.test(next)) return
    timer.current = setTimeout(() => {
      if (next.toLowerCase() !== value.toLowerCase()) void onSave(next.toLowerCase())
    }, 300)
  }
  return (
    <div className="ct-color">
      <input id={id} className="ct-color__swatch" type="color" value={/^#[0-9a-f]{6}$/i.test(draft) ? draft : value} onChange={(e) => later(e.target.value)} />
      <TextInput className="ct-color__hex" value={draft} maxLength={7} spellCheck={false} aria-label={value} invalid={!/^#[0-9a-f]{6}$/i.test(draft)} onChange={(e) => later(e.target.value)} />
    </div>
  )
}

function ImageEditor({ id, name, value, preview, onPick, onClear, t }: { id: string; name: string; value: string; preview: string | null; onPick(): Promise<void>; onClear(): Promise<void>; t: ReturnType<typeof useT> }): ReactElement {
  const [busy, setBusy] = useState(false)
  return (
    <div className="ct-image">
      <div className="ct-image__frame">{preview ? <img src={preview} alt={name} /> : <ImageOff size={18} aria-label={t('content.image.none')} />}</div>
      <div className="ct-image__actions">
        <Button
          id={id}
          size="sm"
          icon={<ImagePlus size={14} />}
          loading={busy}
          onClick={() => {
            setBusy(true)
            void onPick().finally(() => setBusy(false))
          }}
        >
          {value ? t('content.image.change') : t('content.image.pick')}
        </Button>
        {value && (
          <Button size="sm" variant="ghost" onClick={() => void onClear()}>
            {t('content.image.remove')}
          </Button>
        )}
      </div>
    </div>
  )
}

/** Items in order: each saved when it is left, added, moved up or removed. */
function ListEditor({ id, value, onSave, t }: { id: string; value: string[]; onSave(value: string[]): Promise<void>; t: ReturnType<typeof useT> }): ReactElement {
  const [items, setItems] = useState(value)
  const [adding, setAdding] = useState('')
  useEffect(() => setItems(value), [value])
  const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i])
  const commit = (next: string[]): void => {
    if (!same(next, value)) void onSave(next)
  }
  const add = (): void => {
    if (!adding.trim() || items.length >= PACK_CONTENT_LIMITS.listItems) return
    const next = [...items, adding.trim()]
    setItems(next)
    setAdding('')
    commit(next)
  }
  return (
    <div className="ct-list">
      {items.map((item, i) => (
        <div key={i} className="ct-list__row">
          <TextInput
            id={i === 0 ? id : undefined}
            value={item}
            maxLength={PACK_CONTENT_LIMITS.itemChars}
            onChange={(e) => setItems(items.map((x, j) => (j === i ? e.target.value : x)))}
            onBlur={() => commit(items)}
          />
          <IconButton size="sm" variant="ghost" icon={<ArrowUp size={14} />} label={t('content.list.up', { item })} disabled={i === 0} onClick={() => {
            const next = [...items]
            ;[next[i - 1], next[i]] = [next[i] as string, next[i - 1] as string]
            setItems(next)
            commit(next)
          }} />
          <IconButton size="sm" variant="ghost" icon={<X size={14} />} label={t('content.list.remove', { item })} onClick={() => {
            const next = items.filter((_, j) => j !== i)
            setItems(next)
            commit(next)
          }} />
        </div>
      ))}
      <div className="ct-list__row">
        <TextInput
          id={items.length === 0 ? id : undefined}
          value={adding}
          placeholder={t('content.list.placeholder')}
          maxLength={PACK_CONTENT_LIMITS.itemChars}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add()
          }}
        />
        <Button size="sm" variant="secondary" icon={<Plus size={14} />} disabled={!adding.trim() || items.length >= PACK_CONTENT_LIMITS.listItems} onClick={add}>
          {t('content.list.add')}
        </Button>
      </div>
    </div>
  )
}
