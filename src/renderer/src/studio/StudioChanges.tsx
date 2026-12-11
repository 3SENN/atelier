/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Studio's Changes (docs/studio.md › Changes): one change per companion
// reply that wrote files, per edit by hand, and per going back; newest
// first. A change shows its files line by line, and Go back to before this
// undoes it and everything after it, as one more change.
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { History, Undo2, User, Wand2 } from 'lucide-react'
import { lineDiff } from '@shared/lineDiff'
import { STUDIO_LIMITS, type StudioChangeSummary, type StudioDraftView, type StudioFileDiff } from '@shared/studio'
import { call, errorText, formatBytes } from '../api'
import { useT } from '../i18n/useT'
import { Badge, Button, EmptyState, RelativeTime, SkeletonRows, cx, toast, useConfirm } from '../ui'
import { useStudioData } from './useStudio'

function authorName(change: StudioChangeSummary, t: ReturnType<typeof useT>): string {
  if (change.author.kind === 'you') return t('studio.changes.you')
  return change.author.name ?? t('studio.changes.companion')
}

export function StudioChanges({ view, focus, readOnly = false }: { view: StudioDraftView; focus: string | null; readOnly?: boolean }): ReactElement {
  const t = useT()
  const list = useStudioData(view.id, (id) => call('studio', 'changes', id))
  const [selected, setSelected] = useState<number | null>(focus !== null && /^\d+$/.test(focus) ? Number(focus) : null)
  const changes = list.data ?? []

  useEffect(() => {
    if (!list.data) return
    if (selected === null || !list.data.some((c) => c.seq === selected)) setSelected(list.data[0]?.seq ?? null)
  }, [list.data, selected])

  if (list.error && !list.data) return <p className="studio-error">{list.error}</p>
  if (!list.data) return <SkeletonRows rows={4} />
  if (changes.length === 0) return <EmptyState icon={<History />} title={t('studio.changes.empty')} />

  const current = changes.find((c) => c.seq === selected) ?? null
  return (
    <div className="studio-split">
      <div className="studio-split__list">
        <ol className="studio-changes" aria-label={t('studio.changes.list', { name: view.name })}>
          {changes.map((c) => (
            <li key={c.seq}>
              <button type="button" className={cx('studio-change', c.seq === selected && 'studio-change--on')} aria-current={c.seq === selected ? 'true' : undefined} onClick={() => setSelected(c.seq)}>
                <span className="studio-change__icon" aria-hidden="true">
                  {c.wentBackTo !== null ? <Undo2 /> : c.author.kind === 'you' ? <User /> : <Wand2 />}
                </span>
                <span className="studio-change__text">
                  <span className="studio-change__who">{c.wentBackTo !== null ? t('studio.changes.wentBack', { seq: c.wentBackTo }) : authorName(c, t)}</span>
                  <span className="studio-change__line">
                    {c.open ? t('studio.changes.working') : <RelativeTime value={c.at} />}
                    {' · '}
                    {t('studio.changes.files', { count: c.files.length })}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ol>
        <p className="studio-foot">{t('studio.changes.kept', { count: STUDIO_LIMITS.changes })}</p>
      </div>
      <div className="studio-split__main">{current ? <ChangeView key={`${current.seq}:${current.open}:${current.files.length}`} draftId={view.id} change={current} readOnly={readOnly} /> : <EmptyState compact title={t('studio.changes.pick')} />}</div>
    </div>
  )
}

function ChangeView({ draftId, change, readOnly }: { draftId: string; change: StudioChangeSummary; readOnly: boolean }): ReactElement {
  const t = useT()
  const confirm = useConfirm()
  const diff = useStudioData(draftId, (id) => call('studio', 'diff', id, change.seq), [change.seq])
  const [busy, setBusy] = useState(false)
  const goBack = async (): Promise<void> => {
    const ok = await confirm({ title: t('studio.changes.goBackTitle', { seq: change.seq }), message: t('studio.changes.goBackMessage'), confirmLabel: t('studio.changes.goBackConfirm') })
    if (!ok) return
    setBusy(true)
    try {
      await call('studio', 'goBack', draftId, change.seq)
      toast.show({ message: t('studio.changes.wentBackDone') })
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="studio-change-view">
      <div className="studio-change-view__head">
        <span className="studio-change-view__title">
          {t('studio.changes.number', { seq: change.seq })} · {authorName(change, t)}
        </span>
        {/* A project's draft is its folder's copy: going back happens in the folder (git, or the companion). */}
        {!readOnly && (
          <Button size="sm" variant="secondary" icon={<Undo2 />} loading={busy} disabled={change.open} onClick={() => void goBack()}>
            {t('studio.changes.goBack')}
          </Button>
        )}
      </div>
      {diff.error && !diff.data ? <p className="studio-error">{diff.error}</p> : !diff.data ? <SkeletonRows rows={6} /> : diff.data.map((file) => <FileDiff key={file.path} file={file} />)}
    </div>
  )
}

const TONE = { added: 'success', changed: 'info', removed: 'danger' } as const

function FileDiff({ file }: { file: StudioFileDiff }): ReactElement {
  const t = useT()
  const result = useMemo(() => (file.text ? lineDiff(file.before ?? '', file.after ?? '') : null), [file])
  return (
    <section className="studio-diff" aria-label={file.path}>
      <header className="studio-diff__head">
        <span className="studio-diff__path">{file.path}</span>
        <Badge tone={TONE[file.change]}>{t(`studio.changes.${file.change}`)}</Badge>
        {result && !result.tooLarge && <span className="studio-diff__count">{t('studio.changes.lines', { added: result.added, removed: result.removed })}</span>}
      </header>
      {!result ? (
        <p className="studio-muted studio-small">{t('studio.changes.notText', { before: formatBytes(file.beforeBytes), after: formatBytes(file.afterBytes) })}</p>
      ) : result.tooLarge ? (
        <p className="studio-muted studio-small">{t('studio.changes.tooLarge')}</p>
      ) : (
        <div className="studio-diff__body">
          {result.hunks.map((hunk, h) => (
            <table key={h} className="studio-diff__hunk">
              <tbody>
                {hunk.lines.map((line, i) => (
                  <tr key={i} className={`studio-diff__line studio-diff__line--${line.kind}`}>
                    <td className="studio-diff__num">{line.old ?? ''}</td>
                    <td className="studio-diff__num">{line.new ?? ''}</td>
                    <td className="studio-diff__mark" aria-hidden="true">
                      {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
                    </td>
                    <td className="studio-diff__text">{line.text || ' '}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
      )}
    </section>
  )
}
