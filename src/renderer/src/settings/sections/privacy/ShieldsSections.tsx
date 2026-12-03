/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useEffect, useId, useState, type ReactElement } from 'react'
import { ListFilter, RefreshCw, ShieldAlert } from 'lucide-react'
import type { SettingsPatch } from '@shared/ipc'
import { AD_LISTS, CUSTOM_FILTERS_MAX, THREAT_LISTS, type AdListId, type FilterListsStatus, type ThreatListStatus } from '@shared/privacyPack'
import { call, errorText } from '../../../api'
import { useT } from '../../../i18n/useT'
import { Button, formatRelative, useToast } from '../../../ui'
import { Card, Field, Row, Section, SwitchRow, TextArea } from '../../kit'
import type { SettingsPageProps } from '../../pageTypes'
import { matchesLanguage } from './shieldsLogic'

// Settings › Privacy: Brave's protections that run on this computer.
// - Filter lists (PV-12, PV-13): when the blocker's lists were last fetched
//   (once a day by themselves) with Update now, the extra lists, and your own
//   filters. A change rebuilds the blocker in the background.
// - Dangerous sites (PV-14): the switch, and when each list was last fetched.

const POLL_MS = 1500

export function FilterListsSection({ settings, update }: SettingsPageProps): ReactElement {
  const t = useT()
  const toast = useToast()
  const customId = useId()
  const [status, setStatus] = useState<FilterListsStatus | null>(null)
  const [draft, setDraft] = useState(settings.adblockCustomFilters)
  const [saving, setSaving] = useState(false)
  useEffect(() => setDraft(settings.adblockCustomFilters), [settings.adblockCustomFilters])

  const fail = (err: unknown): void => void toast.show({ tone: 'error', message: t('privacyPack.saveFailed', { message: errorText(err) }) })
  const load = useCallback(async (): Promise<void> => {
    try {
      setStatus(await call('privacy', 'filterLists'))
    } catch {
      // The row says nothing new until the next try.
    }
  }, [])
  useEffect(() => void load(), [load, settings.adblockLists.join(','), settings.adblockCustomFilters])
  // A rebuild runs in the background after a change; the row follows it.
  useEffect(() => {
    if (status?.state !== 'updating') return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [status?.state, load])

  const save = (patch: SettingsPatch): Promise<void> => update(patch).then(() => load(), fail)
  const toggle = (id: AdListId, on: boolean): void => {
    void save({ adblockLists: on ? [...new Set([...settings.adblockLists, id])] : settings.adblockLists.filter((l) => l !== id) })
  }
  const updateNow = async (): Promise<void> => {
    setStatus((s) => (s ? { ...s, state: 'updating' } : s))
    try {
      setStatus(await call('privacy', 'updateFilterLists'))
    } catch (err) {
      fail(err)
    }
  }
  const saveCustom = async (): Promise<void> => {
    setSaving(true)
    try {
      await update({ adblockCustomFilters: draft })
      toast.show({ tone: 'success', message: t('privacyPack.filters.customSaved') })
      await load()
    } catch (err) {
      fail(err)
    } finally {
      setSaving(false)
    }
  }

  const statusText = (): string => {
    if (!settings.adblock) return t('privacyPack.filters.off')
    if (!status) return ''
    if (status.state === 'updating') return t('privacyPack.filters.updating')
    const when = status.updatedAt === null ? null : formatRelative(status.updatedAt)
    const base = status.rules > 0 && when ? t('privacyPack.filters.ready', { count: status.rules, when }) : when ? t('privacyPack.filters.readyNoCount', { when }) : t('privacyPack.filters.never')
    return status.state === 'failed' ? `${base} · ${t('privacyPack.filters.failed')}` : base
  }
  const uiLanguage = document.documentElement.lang || navigator.language
  const dirty = draft !== settings.adblockCustomFilters

  return (
    <Section title={t('privacyPack.filters.section')}>
      <Card>
        <Row anchor="filter-lists" icon={<ListFilter />} title={t('privacyPack.filters.lists')} description={`${t('privacyPack.filters.listsBody')} ${statusText()}`}>
          <Button size="sm" variant="secondary" icon={<RefreshCw />} disabled={!settings.adblock} loading={status?.state === 'updating'} onClick={() => void updateNow()}>
            {t('privacyPack.filters.update')}
          </Button>
        </Row>
        {AD_LISTS.map((list) => (
          <SwitchRow
            key={list.id}
            anchor={`filter-list-${list.id}`}
            label={list.name}
            description={[
              t(list.kind === 'regional' ? 'privacyPack.filters.regional' : 'privacyPack.filters.annoyances'),
              matchesLanguage(list.lang, uiLanguage) ? t('privacyPack.filters.yourLanguage') : null,
              t('privacyPack.cookies.listSource', { source: list.source, licence: list.licence }),
            ]
              .filter(Boolean)
              .join(' · ')}
            checked={settings.adblockLists.includes(list.id)}
            disabled={!settings.adblock}
            onChange={(on) => toggle(list.id, on)}
          />
        ))}
        <Row anchor="custom-filters" title={t('privacyPack.filters.custom')} description={t('privacyPack.filters.customBody', { count: status?.customRules ?? 0 })} stack>
          <Field label={t('privacyPack.filters.customLabel')} htmlFor={customId}>
            <TextArea
              id={customId}
              rows={5}
              code
              spellCheck={false}
              maxLength={CUSTOM_FILTERS_MAX}
              placeholder={t('privacyPack.filters.customPlaceholder')}
              value={draft}
              disabled={!settings.adblock}
              onChange={(e) => setDraft(e.target.value)}
            />
          </Field>
          <div className="sp-actions">
            <Button size="sm" variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(settings.adblockCustomFilters)}>
              {t('privacyPack.filters.customRevert')}
            </Button>
            <Button size="sm" variant="primary" disabled={!dirty || !settings.adblock} loading={saving} onClick={() => void saveCustom()}>
              {t('privacyPack.filters.customSave')}
            </Button>
          </div>
        </Row>
      </Card>
    </Section>
  )
}

export function DangerousSitesSection({ settings, update }: SettingsPageProps): ReactElement {
  const t = useT()
  const toast = useToast()
  const [lists, setLists] = useState<ThreatListStatus[]>([])
  const load = useCallback(async (): Promise<void> => {
    try {
      setLists(await call('privacy', 'threatLists'))
    } catch {
      // Shown again on the next try.
    }
  }, [])
  useEffect(() => void load(), [load, settings.dangerousSiteLists])
  const busy = lists.some((l) => l.state === 'updating')
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [busy, load])

  const updateNow = async (): Promise<void> => {
    setLists((ls) => ls.map((l) => ({ ...l, state: 'updating' })))
    try {
      setLists(await call('privacy', 'updateThreatLists'))
    } catch (err) {
      toast.show({ tone: 'error', message: t('privacyPack.saveFailed', { message: errorText(err) }) })
      void load()
    }
  }
  const statusOf = (s: ThreatListStatus | undefined): string => {
    if (!settings.dangerousSiteLists) return t('privacyPack.threats.off')
    if (!s || (s.updatedAt === null && s.state !== 'updating')) return s?.state === 'failed' ? t('privacyPack.threats.failed') : t('privacyPack.threats.never')
    if (s.state === 'updating') return t('privacyPack.threats.updating')
    const ready = t('privacyPack.threats.ready', { count: s.hosts, when: formatRelative(s.updatedAt ?? Date.now()) })
    return s.state === 'failed' ? `${ready} · ${t('privacyPack.threats.failed')}` : ready
  }

  return (
    <Section title={t('privacyPack.threats.section')}>
      <Card>
        <SwitchRow
          anchor="dangerous-sites"
          label={t('privacyPack.threats.label')}
          description={t('privacyPack.threats.body')}
          checked={settings.dangerousSiteLists}
          onChange={(dangerousSiteLists) => void update({ dangerousSiteLists }).catch((err: unknown) => toast.show({ tone: 'error', message: t('privacyPack.saveFailed', { message: errorText(err) }) }))}
        />
        {THREAT_LISTS.map((list) => (
          <Row
            key={list.id}
            anchor={`threat-list-${list.id}`}
            icon={<ShieldAlert />}
            title={t(list.id === 'malware' ? 'privacyPack.threats.malware' : 'privacyPack.threats.phishing')}
            description={`${list.name} · ${t('privacyPack.cookies.listSource', { source: list.source, licence: list.licence })} · ${statusOf(lists.find((l) => l.id === list.id))}`}
          />
        ))}
        <Row anchor="dangerous-sites-update" title={t('privacyPack.threats.updateTitle')} description={t('privacyPack.threats.updateBody')}>
          <Button size="sm" variant="secondary" icon={<RefreshCw />} disabled={!settings.dangerousSiteLists} loading={busy} onClick={() => void updateNow()}>
            {t('privacyPack.filters.update')}
          </Button>
        </Row>
      </Card>
    </Section>
  )
}
