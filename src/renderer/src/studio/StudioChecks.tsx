/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Studio's Checks (docs/studio.md › Checks): the last run, by you or by
// the companion's test_pack. Validation problems, each panel and tool, the
// first app played for two seconds with a picture at the start and after,
// what the design check found, what it asks for, and the log. Ask to fix it sends the problems to the
// draft's chat.
import { useState, type ReactElement } from 'react'
import { CircleAlert, CircleCheck, PlayCircle } from 'lucide-react'
import { DESIGN_RULES } from '@shared/appDesign'
import type { StudioCheck, StudioDraftView } from '@shared/studio'
import { atelier, call, errorText } from '../api'
import { useLanguage, useT, type T } from '../i18n/useT'
import { PermissionList } from '../packs/PermissionList'
import { Button, cx, formatRelative, toast, useNow } from '../ui'
import { closeStudioSheet } from './useStudio'

/** Everything a check found wrong, one line each. */
/** A rule's words (`rule` or `rule.fix`) in the app's language; the check's own English for a rule it doesn't know. */
function designText(t: T, key: string, english: string): string {
  return DESIGN_RULES.includes(key.replace(/\.fix$/, '')) ? t(`studio.design.${key}` as Parameters<T>[0]) : english
}

export function checkProblems(check: StudioCheck | null, problems: readonly string[]): string[] {
  const out = [...problems]
  if (!check) return out
  for (const p of check.problems) if (!out.includes(p)) out.push(p)
  for (const panel of check.panels) for (const e of panel.errors) out.push(`${panel.panel}: ${e}`)
  if (check.playtest) for (const e of check.playtest.errors) out.push(`${check.playtest.app}: ${e}`)
  for (const r of check.results) if (!r.ok && r.error) out.push(`${r.tool}: ${r.error}`)
  return out
}

export function StudioChecks({ view }: { view: StudioDraftView }): ReactElement {
  const t = useT()
  const [running, setRunning] = useState(false)
  const now = useNow()
  const check = view.lastCheck
  const problems = checkProblems(check, view.problems)
  // A check kept from before the design check has none.
  const design = check?.design ?? []
  // The check writes its findings in English, with counts and CSS for the companion; other languages get each rule's own words.
  const english = useLanguage().locale.toLowerCase().startsWith('en')

  const run = async (): Promise<void> => {
    setRunning(true)
    try {
      await call('studio', 'check', view.id)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setRunning(false)
    }
  }
  const askToFix = async (): Promise<void> => {
    if (!view.chatId) return void toast.show({ tone: 'error', message: t('studio.checks.noChat') })
    try {
      await atelier.agent.send(view.chatId, t('studio.checks.fixMessage', { problems: problems.map((p) => `- ${p}`).join('\n') }))
      closeStudioSheet()
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    }
  }

  return (
    <div className="studio-checks">
      <div className="studio-checks__head">
        {check ? (
          <span className={cx('studio-checks__verdict', check.ok && problems.length === 0 ? 'studio-checks__verdict--ok' : 'studio-checks__verdict--bad')}>
            {check.ok && problems.length === 0 ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
            <span>
              <strong>{check.ok && problems.length === 0 ? t('studio.checks.passed') : t('studio.checks.failed')}</strong>
              <span className="studio-muted studio-small">{t(check.by === 'you' ? 'studio.checks.byYou' : 'studio.checks.byCompanion', { time: formatRelative(check.at, now) })}</span>
            </span>
          </span>
        ) : (
          <p className="studio-muted">{t('studio.checks.intro')}</p>
        )}
        <Button size="sm" variant={check ? 'secondary' : 'primary'} icon={<PlayCircle />} loading={running} onClick={() => void run()}>
          {running ? t('studio.checks.running') : check ? t('studio.checks.again') : t('studio.checks.run')}
        </Button>
      </div>

      {problems.length > 0 && (
        <section className="studio-checks__section studio-checks__section--bad" aria-label={t('studio.checks.problems')}>
          <h3>{t('studio.checks.problems')}</h3>
          <ul className="studio-checks__problems">
            {problems.slice(0, 30).map((p, i) => (
              <li key={i} className="studio-mono">
                {p}
              </li>
            ))}
          </ul>
          {view.chatId && (
            <Button size="sm" variant="primary" onClick={() => void askToFix()}>
              {t('studio.checks.fix')}
            </Button>
          )}
        </section>
      )}

      {check && check.images.length > 0 && (
        <section className="studio-checks__section" aria-label={t('studio.checks.pictures')}>
          <h3>{t('studio.checks.pictures')}</h3>
          <div className="studio-checks__frames">
            {check.images.map((image) => (
              <figure key={image.label} className="studio-checks__frame">
                <img src={image.src} alt={image.label} />
                <figcaption>{image.label}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      {check && design.length > 0 && (
        <section className="studio-checks__section" aria-label={t('studio.checks.design')}>
          <h3>{t('studio.checks.design')}</h3>
          <ul className="studio-checks__problems">
            {design.map((f, i) => (
              <li key={`${f.rule}:${i}`} className={cx(f.hint && 'studio-muted')}>
                {f.hint && `${t('studio.checks.hint')}: `}
                {english ? f.what : designText(t, f.rule, f.what)}
                {f.where && (
                  <>
                    {' · '}
                    <span className="studio-mono">{f.where}</span>
                  </>
                )}
                {` · ${english ? f.fix : designText(t, `${f.rule}.fix`, f.fix)}`}
              </li>
            ))}
          </ul>
        </section>
      )}

      {check && (check.playtest || check.panels.length > 0 || check.results.length > 0) && (
        <section className="studio-checks__section">
          <ul className="studio-checks__parts">
            {check.playtest && (
              <Part ok={check.playtest.ok} label={t('studio.checks.app', { name: check.playtest.app })} detail={check.playtest.frames ? t('studio.checks.frames', { average: Math.round(check.playtest.frames.average), p95: Math.round(check.playtest.frames.p95) }) : null} />
            )}
            {check.panels.map((p) => (
              <Part key={p.panel} ok={p.ok} label={t('studio.checks.panel', { name: p.panel })} detail={null} />
            ))}
            {check.results.map((r, i) => (
              <Part key={`${r.tool}:${i}`} ok={r.ok} label={t('studio.checks.tool', { name: r.tool })} detail={r.ok ? (r.result ?? null) : (r.error ?? null)} />
            ))}
          </ul>
        </section>
      )}

      {check && (
        <section className="studio-checks__section">
          <h3>{t('studio.checks.asks')}</h3>
          <PermissionList lines={check.permissions} label={t('studio.checks.asks')} />
        </section>
      )}

      {check && check.log.length > 0 && (
        <details className="studio-checks__log">
          <summary>{t('studio.checks.log')}</summary>
          <pre className="studio-mono">{check.log.join('\n')}</pre>
        </details>
      )}
    </div>
  )
}

function Part({ ok, label, detail }: { ok: boolean; label: string; detail: string | null }): ReactElement {
  const t = useT()
  return (
    <li className={cx('studio-part', !ok && 'studio-part--bad')}>
      {ok ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
      <span className="studio-part__label">{label}</span>
      <span className="studio-part__detail">{detail ?? (ok ? t('studio.checks.works') : '')}</span>
    </li>
  )
}
