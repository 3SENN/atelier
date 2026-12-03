/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The Apps section of atelier://workspace, lazily imported by sections.ts
// (AP-01, AP-03): every app you have (websites saved as apps, apps from
// packs, apps your companions built) as one launcher: an icon and a name, A
// to Z. A click opens the app; its menu (⋯ or right-click) has the rest. Search
// and the filter by where apps come from show once there are enough to need
// them; the sites you use a lot follow as a short row. A built app opens a
// detail view with the still, versions and restore. New app, and Get more
// apps (Packs › Discover).
import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { AppWindow, ArrowLeft, Download, MoreHorizontal, Plus, RotateCcw, Store, Trash2 } from 'lucide-react'
import { SHARED_OWNER } from '@shared/chats'
import type { AppSummary, AppVersion } from '@shared/apps'
import { packsPageUrl } from '@shared/packs'
import { parseAppRef, showOf, type AppItem } from '@shared/sidebarApps'
import type { WebApp } from '@shared/webApps'
import { call, errorText, formatBytes } from '../../../api'
import { AppGlyph } from '../../../apps/AppGlyph'
import { AppStill } from '../../../apps/AppPreviewCard'
import { NewAppSheet } from '../../../apps/NewAppSheet'
import { AppLogo } from '../../../apps/SidebarApps'
import { filterLauncher, launcherCounts, launcherKind, showLauncherTools, sortLauncher, type LauncherFilter } from '../../../apps/launcherLogic'
import { t } from '../../../i18n/useT'
import { useCompanions, useEvent, useLiveResource, useResource } from '../../../settings/data'
import { Badge, Button, EmptyState, ErrorState, IconButton, InlineRename, RelativeTime, SegmentedControl, SkeletonRows, cx, showContextMenu, showMenu, useConfirm, useToast, type MenuItemSpec } from '../../../ui'
import { SearchBox, SectionHead } from '../../../workspace/kit'
import { goWorkspace } from '../../../workspace/open'
import '../../../workspace/workspace.css'
import '../../../apps/platform.css'
import { shareAsPack } from '../../../packs/share'
import { SuggestedSites, useSuggestedSites, useWebApps } from './WebApps'
import { WebAppIcon } from '../../../apps/WebAppIcon'
import { chosenShow, openAppItem, setAppShow, sidebarMenuItems, useAppLibrary } from '../../../apps/library'
import { useSettingsView } from '../../../companion-card/useLoaded'

export interface AppsSectionProps {
  /** atelier://workspace/apps/<id> opens that app's detail. */
  itemId?: string | null
}

type AppDetail = AppSummary & { versions: AppVersion[] }

export function companionLabel(id: string, companions: ReadonlyArray<{ id: string; name: string }> | null): string {
  if (id === SHARED_OWNER) return t('platform.common.shared')
  return companions?.find((c) => c.id === id)?.name ?? t('platform.common.aCompanion')
}

/** Get more apps: Discover on the Packs page. */
export function browsePacks(): void {
  void call('pages', 'open', packsPageUrl({ tab: 'browse' }))
}

const FILTER_LABEL = { all: 'platform.library.filter.all', web: 'platform.library.filter.web', pack: 'platform.library.filter.pack', built: 'platform.library.filter.built' } as const

export default function AppsSection({ itemId = null }: AppsSectionProps): ReactElement {
  const items = useAppLibrary()
  const built = useLiveResource(() => call('apps', 'list'), 'apps', (e) => e.items)
  const webApps = useWebApps()
  const suggested = useSuggestedSites()
  const companions = useCompanions()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<LauncherFilter>('all')
  const [selected, setSelected] = useState<string | null>(itemId)
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const pins = useSettingsView()?.sidebar.apps ?? []
  const confirm = useConfirm()
  const toast = useToast()

  useEffect(() => setSelected(itemId), [itemId])

  const all = useMemo(() => sortLauncher(items ?? []), [items])
  const counts = launcherCounts(all)
  const tools = showLauncherTools(all.length)
  // A filter whose last app went away (or that no longer shows) shows everything again.
  const activeFilter: LauncherFilter = tools && filter !== 'all' && counts.some((c) => c.kind === filter) ? filter : 'all'
  const searching = tools ? query : ''
  const shown = filterLauncher(all, activeFilter, searching)
  const webOf = (id: string): WebApp | undefined => webApps?.find((a) => a.id === id)
  const builtOf = (id: string): AppSummary | undefined => built.data?.find((a) => a.id === id)
  const runnable = (app: AppSummary | undefined): boolean => Boolean(app && (app.currentVersionId ?? app.draftVersionId))

  const failed = (err: unknown): void => {
    toast.show({ tone: 'error', message: errorText(err) })
  }
  const openBuilt = (app: AppSummary, versionId?: string): void => {
    Promise.resolve(call('apps', 'open', app.id, versionId)).catch(failed)
  }
  const exportHtml = async (app: AppSummary): Promise<void> => {
    try {
      const path = await call('apps', 'exportHtml', app.id)
      if (path) toast.show({ tone: 'success', message: t('platform.apps.exported', { name: app.name }) })
    } catch (err) {
      failed(err)
    }
  }
  const removeBuilt = async (app: AppSummary): Promise<void> => {
    const ok = await confirm({ title: t('platform.apps.delete.title', { name: app.name }), message: t('platform.apps.delete.message'), confirmLabel: t('platform.apps.delete.confirm'), destructive: true })
    if (!ok) return
    try {
      await call('apps', 'remove', app.id)
      if (selected === app.id) setSelected(null)
      toast.show({ message: t('platform.apps.deleted', { name: app.name }), action: { label: t('platform.common.recentlyDeleted'), onAction: () => goWorkspace('trash') } })
    } catch (err) {
      failed(err)
    }
  }

  /** A click: the app itself; a built app that was never saved has nothing to run yet, so its details. */
  const launch = (item: AppItem): void => {
    const ref = parseAppRef(item.ref)
    if (ref?.kind === 'built' && !runnable(builtOf(ref.id))) setSelected(ref.id)
    else openAppItem(item)
  }

  /** What an app's menu offers: opening it, where it shows, and what fits its kind. */
  const menuOf = (item: AppItem): { items: MenuItemSpec[]; run(id: string | null): void } => {
    const ref = parseAppRef(item.ref)
    const sidebar: MenuItemSpec[] = [{ id: 'sep-sidebar', label: '', type: 'separator' }, ...sidebarMenuItems(showOf(item, pins))]
    const show = (id: string | null): boolean => {
      const choice = chosenShow(id)
      if (choice) setAppShow(pins, item.ref, choice)
      return choice !== null
    }
    if (ref?.kind === 'web') {
      const app = webOf(ref.id)
      return {
        items: [
          { id: 'open', label: t('platform.webApps.open') },
          { id: 'window', label: t('platform.webApps.ownWindow'), type: 'checkbox', checked: (app?.opens ?? 'window') === 'window' },
          ...sidebar,
          { id: 'sep-edit', label: '', type: 'separator' },
          { id: 'rename', label: t('platform.webApps.rename') },
          { id: 'remove', label: t('platform.webApps.remove'), danger: true },
        ],
        run: (id) => {
          if (show(id)) return
          if (id === 'open') openAppItem(item)
          else if (id === 'window') void Promise.resolve(call('webApps', 'setOpens', ref.id, app?.opens === 'tab' ? 'window' : 'tab')).catch(failed)
          else if (id === 'rename') setRenaming(item.ref)
          else if (id === 'remove')
            void Promise.resolve(call('webApps', 'remove', ref.id)).then(() => toast.show({ message: t('platform.webApps.removed', { name: item.name }) }), failed)
        },
      }
    }
    if (ref?.kind === 'built') {
      const app = builtOf(ref.id)
      const canRun = runnable(app)
      return {
        items: [
          { id: 'open', label: t('platform.apps.open'), enabled: canRun },
          ...sidebar,
          { id: 'sep-more', label: '', type: 'separator' },
          { id: 'details', label: t('platform.apps.details') },
          { id: 'export', label: t('platform.apps.export'), enabled: canRun },
          { id: 'share-pack', label: t('packs.share.action'), enabled: canRun },
          { id: 'delete', label: t('platform.apps.delete.menu'), danger: true },
        ],
        run: (id) => {
          if (show(id) || !app) return
          if (id === 'open') openBuilt(app)
          else if (id === 'details') setSelected(app.id)
          else if (id === 'export') void exportHtml(app)
          else if (id === 'share-pack') void shareAsPack('app', app.id)
          else if (id === 'delete') void removeBuilt(app)
        },
      }
    }
    return {
      items: [
        { id: 'open', label: t('platform.library.open') },
        ...(item.kind === 'pack-panel' ? [{ id: 'open-tab', label: t('platform.library.openInTab') }] : []),
        ...sidebar,
        { id: 'sep-pack', label: '', type: 'separator' },
        { id: 'pack', label: t('platform.library.aboutPack', { pack: item.source }) },
      ],
      run: (id) => {
        if (show(id)) return
        if (id === 'open') openAppItem(item)
        else if (id === 'open-tab') openAppItem(item, { inTab: true })
        else if (id === 'pack' && ref && 'packId' in ref) void call('pages', 'open', packsPageUrl({ pack: ref.packId }))
      },
    }
  }

  const actions = (
    <>
      <Button variant="ghost" icon={<Store />} onClick={browsePacks}>
        {t('platform.library.getMore')}
      </Button>
      <Button variant="primary" icon={<Plus />} onClick={() => setCreating(true)}>
        {t('platform.apps.new.button')}
      </Button>
    </>
  )
  const empty = items !== null && all.length === 0 && suggested.length === 0
  // The sites to save are a hint for the whole list, not for a search or another kind.
  const showSuggestions = searching.trim() === '' && (activeFilter === 'all' || activeFilter === 'web')

  return (
    <section className="ws-card" aria-label={t('platform.apps.title')}>
      {selected ? (
        <AppDetailView
          appId={selected}
          companions={companions.items}
          onBack={() => setSelected(null)}
          onOpen={openBuilt}
          onExport={(app) => void exportHtml(app)}
          onDelete={(app) => void removeBuilt(app)}
        />
      ) : (
        <>
          <SectionHead title={t('platform.apps.title')} subtitle={items && all.length > 0 ? t('platform.apps.count', { count: all.length }) : undefined} actions={actions} />
          <div className="ws-card__body">
            {items === null ? (
              <SkeletonRows rows={3} avatar label={t('platform.apps.loading')} />
            ) : empty ? (
              <EmptyState compact icon={<AppWindow />} title={t('platform.apps.count', { count: 0 })} description={t('platform.library.emptyAll')} />
            ) : (
              <>
                {tools && (
                  <div className="al-tools">
                    <SearchBox value={query} onChange={setQuery} placeholder={t('platform.apps.search')} />
                    {counts.length > 1 && (
                      <SegmentedControl<LauncherFilter>
                        size="sm"
                        label={t('platform.library.filter.label')}
                        value={activeFilter}
                        onChange={setFilter}
                        options={[{ value: 'all', label: t(FILTER_LABEL.all) }, ...counts.map((c) => ({ value: c.kind, label: t(FILTER_LABEL[c.kind]) }))]}
                      />
                    )}
                  </div>
                )}
                {all.length > 0 && shown.length === 0 ? (
                  <EmptyState
                    compact
                    title={t('platform.common.noMatch', { query: searching })}
                    action={
                      <Button
                        onClick={() => {
                          setQuery('')
                          setFilter('all')
                        }}
                      >
                        {t('platform.common.clearSearch')}
                      </Button>
                    }
                  />
                ) : (
                  <ul className="al-grid" aria-label={t('platform.apps.title')}>
                    {shown.map((item) => {
                      const ref = parseAppRef(item.ref)
                      const draft = ref?.kind === 'built' && !builtOf(ref.id)?.currentVersionId
                      return (
                        <LauncherTile
                          key={item.ref}
                          item={item}
                          draft={draft}
                          renaming={renaming === item.ref}
                          onLaunch={() => launch(item)}
                          menu={() => menuOf(item)}
                          onRenamed={() => setRenaming(null)}
                        />
                      )
                    })}
                  </ul>
                )}
                {showSuggestions && <SuggestedSites suggested={suggested} />}
              </>
            )}
          </div>
        </>
      )}
      <NewAppSheet
        open={creating}
        onClose={(chatId) => {
          setCreating(false)
          if (chatId) toast.show({ message: t('platform.apps.new.started') })
        }}
      />
    </section>
  )
}

/** One app in the launcher: its icon and name (a draft says so). A click opens it; ⋯ or a right-click opens its menu. */
function LauncherTile({ item, draft, renaming, onLaunch, menu, onRenamed }: { item: AppItem; draft: boolean; renaming: boolean; onLaunch(): void; menu(): { items: MenuItemSpec[]; run(id: string | null): void }; onRenamed(): void }): ReactElement {
  const kind = launcherKind(item)
  const ref = parseAppRef(item.ref)
  const icon = (
    <span className={cx('al-icon', `al-icon--${kind}`)} aria-hidden="true">
      {ref?.kind === 'built' ? <AppGlyph id={ref.id} name={item.name} size="lg" /> : kind === 'web' ? <WebAppIcon name={item.name} icon={item.icon} /> : <AppLogo item={item} size={30} />}
    </span>
  )
  if (renaming && ref?.kind === 'web') {
    return (
      <li className="al-item">
        <span className="al-tile al-tile--editing">
          {icon}
          <InlineRename
            value={item.name}
            label={t('platform.webApps.rename')}
            editing
            activation="none"
            maxLength={60}
            onEditingChange={(on) => !on && onRenamed()}
            onCommit={(name) => call('webApps', 'rename', ref.id, name).then(onRenamed)}
          />
        </span>
      </li>
    )
  }
  const openMenu = (anchor: Parameters<typeof showMenu>[1] | { clientX: number; clientY: number; currentTarget: EventTarget | null; preventDefault(): void }): void => {
    const { items, run } = menu()
    void ('clientX' in anchor ? showContextMenu(anchor, items) : showMenu(items, anchor)).then(run)
  }
  return (
    <li className="al-item" data-kind={kind}>
      <button type="button" className="al-tile" onClick={onLaunch} onContextMenu={(e) => openMenu(e)} title={item.source} aria-label={t('platform.library.openLabel', { name: item.name })}>
        {icon}
        <span className="al-name">{item.name}</span>
        {draft && <span className="al-note">{t('platform.apps.label.draft')}</span>}
      </button>
      <IconButton className="al-more" size="sm" label={t('platform.library.more', { name: item.name })} icon={<MoreHorizontal />} aria-haspopup="menu" onClick={(e) => openMenu(e.currentTarget)} />
    </li>
  )
}

function AppDetailView({
  appId,
  companions,
  onBack,
  onOpen,
  onExport,
  onDelete,
}: {
  appId: string
  companions: ReadonlyArray<{ id: string; name: string }> | null
  onBack(): void
  onOpen(app: AppSummary, versionId?: string): void
  onExport(app: AppSummary): void
  onDelete(app: AppSummary): void
}): ReactElement {
  const app = useResource<AppDetail>(() => call('apps', 'get', appId), appId, { keep: true })
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  useEvent('apps', (e) => {
    if (e.items.some((a) => a.id === appId)) void app.reload()
    else onBack()
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack])

  const back = (
    <IconButton label={t('platform.apps.back')} icon={<ArrowLeft />} onClick={onBack} />
  )
  if (app.error && !app.data) {
    return (
      <>
        <SectionHead lead={back} title={t('platform.apps.title')} />
        <div className="ws-card__body">
          <ErrorState title={t('platform.apps.card.goneTitle')} message={app.error} onRetry={app.reload} />
        </div>
      </>
    )
  }
  if (!app.data) {
    return (
      <>
        <SectionHead lead={back} title={t('platform.apps.title')} />
        <div className="ws-card__body">
          <SkeletonRows rows={3} label={t('platform.apps.loading')} />
        </div>
      </>
    )
  }

  const data = app.data
  const runnable = data.currentVersionId ?? data.draftVersionId
  const act = async (key: string, fn: () => Promise<unknown>, done: string): Promise<void> => {
    setBusy(key)
    try {
      await fn()
      toast.show({ tone: 'success', message: done })
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }
  const labelOf = (v: AppVersion): string => (v.id === data.draftVersionId ? t('platform.apps.label.draft') : v.label === 'restored' ? t('platform.apps.label.restored') : t('platform.apps.label.saved'))

  return (
    <>
      <SectionHead
        lead={back}
        title={data.name}
        subtitle={t('platform.apps.madeBy', { companion: companionLabel(data.createdBy, companions) })}
        actions={
          <>
            <IconButton label={t('platform.apps.export')} icon={<Download />} disabled={!runnable} onClick={() => onExport(data)} />
            <IconButton label={t('platform.apps.delete.menu')} tone="danger" icon={<Trash2 />} onClick={() => onDelete(data)} />
            <Button variant="primary" icon={<AppWindow />} disabled={!runnable} onClick={() => onOpen(data)}>
              {t('platform.apps.open')}
            </Button>
          </>
        }
      />
      <div className="ws-card__body">
        <div className="pl-detail">
          <div className="pl-detail__head">
            <AppGlyph id={data.id} name={data.name} size="lg" />
            <div className="pl-detail__titles">
              <p className="pl-muted" style={{ margin: 0 }}>
                {data.description || t('platform.apps.noDescription')}
              </p>
              <div className="pl-detail__meta">
                <span>
                  {t('platform.apps.updated')} <RelativeTime value={data.updatedAt} />
                </span>
                <span>{t('platform.apps.versionCount', { count: data.versions.length })}</span>
                {!data.currentVersionId && <Badge tone="warning">{t('platform.apps.notSavedYet')}</Badge>}
              </div>
            </div>
          </div>
          {runnable && <AppStill appId={data.id} versionId={runnable} name={data.name} onOpen={() => onOpen(data)} />}
          <div>
            <h3 className="pl-section-title">{t('platform.apps.versions')}</h3>
            {data.versions.length === 0 ? (
              <p className="pl-faint">{t('platform.apps.noVersions')}</p>
            ) : (
              <ul className="pl-versions">
                {data.versions.map((v) => {
                  const current = v.id === data.currentVersionId
                  const draft = v.id === data.draftVersionId
                  return (
                    <li key={v.id} className="pl-version">
                      <span className="pl-version__main">
                        <Badge tone={draft ? 'warning' : current ? 'success' : 'neutral'}>{current ? t('platform.apps.label.current') : labelOf(v)}</Badge>
                        <RelativeTime value={v.at} />
                        <span className="pl-faint">{formatBytes(v.size)}</span>
                      </span>
                      <span className="pl-row-actions">
                        <Button size="sm" variant="ghost" onClick={() => onOpen(data, v.id)} aria-label={t('platform.apps.openVersion')}>
                          {t('platform.apps.preview')}
                        </Button>
                        {draft ? (
                          <Button size="sm" loading={busy === v.id} onClick={() => void act(v.id, () => call('apps', 'saveDraft', data.id, v.id), t('platform.apps.card.saved', { name: data.name }))}>
                            {t('platform.apps.card.save')}
                          </Button>
                        ) : (
                          !current && (
                            <Button size="sm" icon={<RotateCcw />} loading={busy === v.id} onClick={() => void act(v.id, () => call('apps', 'restoreVersion', data.id, v.id), t('platform.apps.restored'))}>
                              {t('platform.apps.restore')}
                            </Button>
                          )
                        )}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <p className="pl-faint" style={{ margin: 0 }}>
            {t('platform.apps.sandboxNote')}
          </p>
        </div>
      </div>
    </>
  )
}
