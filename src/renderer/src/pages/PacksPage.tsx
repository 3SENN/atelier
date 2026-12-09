/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// atelier://packs (docs/packs.md): what needs you first (updates waiting for
// a review, packs a companion is still building), then your packs as one
// compact list, a row each: what it is (an app, a game, a world, skills, a
// look, a companion, tools), its name, one line (what's wrong, else what it
// does) and Open. The packs that come with Atelier follow under their own
// heading; a filter by type shows once there are many. A row opens the
// pack's sheet with everything else. Browse lists the community indexes you
// added. Add installs from a file, a link or a folder, and New pack has a
// companion build one. Every install and update opens the review sheet first.
// The address can say what to show: ?pack=<id>, ?draft=<id>&review=1,
// ?tab=browse or ?install=<https url>.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { ChevronDown, Globe, MoreHorizontal, Package, Plus, RefreshCw, Trash2, Wand2 } from 'lucide-react'
import { DEFAULT_PACK_INDEXES, isFeaturedPackId, type PackDraftSummary, type PackIndexEntry, type PackReview, type PackSummary, type PacksState } from '@shared/packs'
import { internalQuery } from '@shared/url'
import { call, errorText } from '../api'
import { openStudio } from '../studio/useStudio' // docs/studio.md
import { t } from '../i18n/useT'
import { KindIcon } from '../packs/KindIcon'
import { PackDetail } from '../packs/PackDetail'
import { ReviewSheet } from '../packs/ReviewSheet'
import { cardOpens, filterBrowse, filterPacks, kindCounts, packKind, packsWithUpdates, rowStatus, showKindFilter, sortDrafts, sortPacks, type PackKind } from '../packs/logic'
import { BrowseCard } from '../packs/BrowseCard'
import { FeaturedPacks } from '../packs/FeaturedPacks'
import { DestinationEmpty, DestinationFrame } from '../settings/destinations/common'
import { DestinationToolbar, FilterChip, Notice, PageHeader, TextArea, TextInput } from '../settings/kit'
import { useEvent, useResource } from '../settings/data'
import { Badge, Button, Dialog, ErrorState, IconButton, RelativeTime, Sheet, SkeletonRows, cx, showMenu, useConfirm, useToast } from '../ui'
import '../packs/packs.css'

type View = 'yours' | 'browse'
type BrowseKind = 'all' | 'app' | 'world' | 'pack'

export interface PacksPageProps {
  tabId: string
  url: string
  /** ST-71: with AI off no companion builds a pack, so New pack and the Studio (a draft beside its Creator chat) aren't offered. */
  ai?: boolean
}

/** "Game · Comes with Atelier", "App · By Senne": what a pack is and who made it. */
export function packByline(p: PackSummary): string {
  const by = p.source.kind === 'first-party' ? t('packs.badge.firstParty') : p.author ? t('packs.browse.by', { author: p.author }) : p.builtBy ? t('packs.drafts.builtBy', { name: p.builtBy }) : null
  return [t(`packs.kind.one.${packKind(p)}`), by].filter(Boolean).join(' · ')
}

export function PacksPage({ url, ai = true }: PacksPageProps): ReactElement {
  const toast = useToast()
  const state = useResource<PacksState>(() => call('packs', 'state'))
  useEvent('packs', (event) => state.set(event.state))
  const queryTab = internalQuery(url, 'tab')
  const queryPack = internalQuery(url, 'pack')
  const queryDraft = internalQuery(url, 'draft')
  const queryReview = internalQuery(url, 'review') === '1'
  const queryInstall = internalQuery(url, 'install')
  const queryAdd = internalQuery(url, 'add')
  const queryOpened = internalQuery(url, 'opened')
  const queryKey = internalQuery(url, 'key')
  const queryFind = internalQuery(url, 'find')
  const queryOpen = internalQuery(url, 'open')
  const [view, setView] = useState<View>(queryTab === 'browse' && !queryPack && !queryDraft ? 'browse' : 'yours')
  const [open, setOpen] = useState<string | null>(queryPack)
  const [review, setReview] = useState<PackReview | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [kind, setKind] = useState<PackKind | 'all'>('all')
  const [search, setSearch] = useState('')
  const [browseSearch, setBrowseSearch] = useState(queryFind ?? '')
  const [browseKind, setBrowseKind] = useState<BrowseKind>('all')
  const [linkOpen, setLinkOpen] = useState(false)
  const [sourcesOpen, setSourcesOpen] = useState(false)
  const [building, setBuilding] = useState(false)
  const handled = useRef<string | null>(null)

  const run = async (what: string, action: () => Promise<unknown>): Promise<void> => {
    setBusy(what)
    try {
      await action()
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }

  // What the address asks for, once per address.
  useEffect(() => {
    if (handled.current === url) return
    handled.current = url
    if (queryFind) setBrowseSearch(queryFind)
    if (queryPack) {
      setView('yours')
      setOpen(queryPack)
      // A notification from one of its apps: the app itself.
      if (queryOpen) void run(`open:${queryPack}`, () => call('packs', 'openApp', queryPack, queryOpen))
    } else if (queryDraft) {
      setView('yours')
      if (queryReview) void run(`review:${queryDraft}`, async () => setReview(await call('packs', 'reviewDraft', queryDraft)))
    } else if (queryOpened) {
      void run('opened', async () => setReview(await call('packs', 'openedReview', queryOpened)))
    } else if (queryInstall) {
      void run('link', async () => setReview(await call('packs', 'reviewLink', queryInstall)))
    } else if (queryAdd) {
      // PK-24: a pack's Add link (the website, Featured from the command bar, a world without Worlds): its review from
      // the community index, or the pack itself when it's here already.
      void run('add', async () => {
        const done = await call('packs', 'reviewListed', queryAdd)
        if (done.kind === 'review') setReview(done.review)
        else {
          setView('yours')
          setOpen(done.pack.id)
        }
      })
    } else if (queryTab === 'browse') setView('browse')
    else if (queryTab === 'drafts') setView('yours')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  // An organisation's policy (docs/apps.md › Apps for organisations); without one everything shows as always.
  const policy = state.data?.policy ?? { managed: false, sideloading: true, indexesLocked: false, audit: false, aiProvider: false }
  const packs = sortPacks(state.data?.packs ?? [])
  const drafts = sortDrafts(state.data?.drafts ?? [])
  const kinds = kindCounts(packs)
  const kindFilter = showKindFilter(packs.length, kinds.length)
  // A filter whose last pack went away (or that no longer shows) shows everything again.
  const activeKind = kindFilter && kind !== 'all' && kinds.some((k) => k.kind === kind) ? kind : 'all'
  const shown = filterPacks(packs, activeKind, search)
  const filtering = activeKind !== 'all' || search.trim() !== ''
  const openPack = open ? (packs.find((p) => p.id === open) ?? null) : null
  const updates = filtering ? [] : packsWithUpdates(packs)
  const draftsShown = drafts.length > 0 && !filtering
  // Yours first, then the ones that come with Atelier under their own heading (sortPacks keeps that order).
  const own = shown.filter((p) => p.source.kind !== 'first-party')
  const builtIn = shown.filter((p) => p.source.kind === 'first-party')

  const checkUpdates = (): Promise<void> =>
    run('updates', async () => {
      const found = packsWithUpdates(await call('packs', 'checkUpdates')).length
      toast.show({ message: found === 0 ? t('packs.updates.none') : t('packs.updates.found', { count: found }) })
    })
  const reviewUpdate = (p: PackSummary): Promise<void> => run(`update:${p.id}`, async () => setReview(await call('packs', 'reviewUpdate', p.id)))

  const addMenu = async (anchor: HTMLElement): Promise<void> => {
    const choice = await showMenu(
      [
        { id: 'file', label: t('packs.add.file') },
        { id: 'link', label: t('packs.add.link') },
        { id: 'sep', label: '', type: 'separator' },
        { id: 'folder', label: t('packs.add.folder') },
        // docs/studio.md: a folder (a pack, or a web page) copied into a draft and opened in the Studio.
        ...(ai ? [{ id: 'studio', label: t('studio.packs.import') }] : []),
      ],
      anchor,
    )
    if (choice === 'file') await run('file', async () => setReview(await call('packs', 'reviewFile')))
    else if (choice === 'link') setLinkOpen(true)
    else if (choice === 'folder') await run('folder', async () => setReview(await call('packs', 'loadFolder')))
    else if (choice === 'studio')
      await run('folder', async () => {
        const id = await call('studio', 'importFolder')
        if (!id) return
        const view = await call('studio', 'view', id)
        toast.show({ message: t('studio.packs.imported', { name: view.name }) })
        await openStudio(id)
      })
  }

  const openThing = (p: PackSummary): void => {
    const target = cardOpens(p)
    if (!target) return setOpen(p.id)
    void run(`open:${p.id}`, () => ('app' in target ? call('packs', 'openApp', p.id, target.app) : call('packs', 'openWorld', target.world)))
  }

  return (
    <DestinationFrame label={t('packs.page.title')}>
      <PageHeader
        title={t('packs.page.title')}
        description={t('packs.page.lede')}
        actions={
          <>
            {policy.sideloading && (
              <Button variant="secondary" icon={<Plus />} aria-haspopup="menu" loading={busy === 'file' || busy === 'folder'} onClick={(e) => void addMenu(e.currentTarget)}>
                {t('packs.page.add')}
                <ChevronDown className="pk-add__chevron" aria-hidden />
              </Button>
            )}
            {ai && (
              <Button variant="primary" icon={<Wand2 />} onClick={() => setBuilding(true)}>
                {t('packs.page.new')}
              </Button>
            )}
          </>
        }
      />

      {policy.managed && (
        <Notice tone="info">
          {policy.sideloading ? t('packs.policy.managed') : t('packs.policy.noSideloading')}
          {policy.aiProvider ? ` ${t('packs.policy.aiProvider')}` : ''}
        </Notice>
      )}

      <DestinationToolbar<View>
        segments={{
          label: t('packs.page.sections'),
          value: view,
          options: [
            { value: 'yours', label: <>{t('packs.view.yours')}{state.data && <span className="pk-count">{packs.length}</span>}</> },
            { value: 'browse', label: t('packs.tab.browse') },
          ],
          onChange: setView,
        }}
        search={view === 'yours' ? { value: search, onChange: setSearch, placeholder: t('packs.view.search') } : { value: browseSearch, onChange: setBrowseSearch, placeholder: t('packs.browse.searchPlaceholder') }}
      >
        {view === 'yours' && packs.length > 0 && (
          <Button variant="ghost" icon={<RefreshCw />} loading={busy === 'updates'} onClick={() => void checkUpdates()}>
            {t('packs.page.checkUpdates')}
          </Button>
        )}
        {view === 'browse' && !policy.indexesLocked && (state.data?.indexes.length ?? 0) > 0 && (
          <Button variant="ghost" icon={<Globe />} onClick={() => setSourcesOpen(true)}>
            {t('packs.sources.button')}
          </Button>
        )}
      </DestinationToolbar>

      {state.error && !state.data ? (
        <ErrorState title={t('packs.page.loadError')} message={state.error} onRetry={state.reload} />
      ) : !state.data ? (
        <SkeletonRows rows={4} label={t('packs.page.loading')} />
      ) : view === 'yours' ? (
        <div className="pk-view">
          {state.data.moved.length > 0 && (
            <Notice
              tone="info"
              onDismiss={() => void run('moved:dismiss', async () => Promise.all(state.data!.moved.map((m) => call('packs', 'dismissMoved', m.id))))}
              action={
                <>
                  {state.data.moved.map((m) => (
                    <Button
                      key={m.id}
                      size="sm"
                      variant="primary"
                      icon={<Plus />}
                      loading={busy === `moved:${m.id}`}
                      onClick={() =>
                        void run(`moved:${m.id}`, async () => {
                          const done = await call('packs', 'reviewListed', m.id)
                          if (done.kind === 'review') setReview(done.review)
                        })
                      }
                    >
                      {t('packs.moved.add', { name: m.name })}
                    </Button>
                  ))}
                </>
              }
            >
              <strong>{t('packs.moved.title')}</strong> {t('packs.moved.body')}
            </Notice>
          )}
          {kindFilter && (
            <div className="pk-chips" role="group" aria-label={t('packs.kind.filter')}>
              <FilterChip label={<>{t('packs.kind.all')}<span className="pk-count">{packs.length}</span></>} pressed={activeKind === 'all'} onClick={() => setKind('all')} />
              {kinds.map((k) => (
                <FilterChip
                  key={k.kind}
                  label={
                    <>
                      {t(`packs.kind.many.${k.kind}`)}
                      <span className="pk-count">{k.count}</span>
                    </>
                  }
                  pressed={activeKind === k.kind}
                  onClick={() => setKind(k.kind)}
                />
              ))}
            </div>
          )}

          {updates.length > 0 && (
            <section className="pk-section" aria-labelledby="pk-updates-title">
              <h2 className="pk-section__title" id="pk-updates-title">
                {t('packs.updates.title')}
              </h2>
              <ul className="pk-rows" aria-labelledby="pk-updates-title">
                {updates.map((p) => (
                  <UpdateRow key={p.id} pack={p} busy={busy === `update:${p.id}`} onReview={() => void reviewUpdate(p)} onDetails={() => setOpen(p.id)} />
                ))}
              </ul>
            </section>
          )}

          {draftsShown && (
            <section className="pk-section" aria-labelledby="pk-drafts-title">
              <h2 className="pk-section__title" id="pk-drafts-title">
                {t('packs.drafts.title')}
              </h2>
              <ul className="pk-drafts">
                {drafts.map((d) => (
                  <DraftRow key={d.id} draft={d} busy={busy} run={run} onReview={setReview} ai={ai} />
                ))}
              </ul>
              {state.data.authorKey && <p className="pk-foot">{t('packs.page.authorKey', { key: state.data.authorKey })}</p>}
            </section>
          )}

          {packs.length === 0 ? (
            drafts.length === 0 && (
              <DestinationEmpty
                icon={<Package />}
                title={t('packs.installed.empty.title')}
                description={t('packs.empty.body')}
                primary={
                  <Button variant="primary" icon={<Globe />} onClick={() => setView('browse')}>
                    {t('packs.empty.browse')}
                  </Button>
                }
                secondary={
                  ai ? (
                    <Button variant="secondary" icon={<Wand2 />} onClick={() => setBuilding(true)}>
                      {t('packs.page.new')}
                    </Button>
                  ) : undefined
                }
              />
            )
          ) : shown.length === 0 ? (
            <DestinationEmpty
              icon={<Package />}
              title={t('packs.view.noMatch')}
              primary={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSearch('')
                    setKind('all')
                  }}
                >
                  {t('packs.view.clear')}
                </Button>
              }
            />
          ) : (
            <>
              {own.length > 0 && (
                <PackList
                  id="pk-installed-title"
                  // A heading only when something sits above it; a page of just your packs needs none.
                  title={updates.length > 0 || draftsShown ? t('packs.tab.installed') : null}
                  label={t('packs.view.yours')}
                  packs={own}
                  busy={busy}
                  onDetails={setOpen}
                  onOpen={openThing}
                />
              )}
              {builtIn.length > 0 && (
                <PackList
                  id="pk-builtin-title"
                  title={own.length > 0 || updates.length > 0 || draftsShown ? t('packs.badge.firstParty') : null}
                  label={t('packs.badge.firstParty')}
                  packs={builtIn}
                  busy={busy}
                  onDetails={setOpen}
                  onOpen={openThing}
                />
              )}
            </>
          )}
        </div>
      ) : (
        <BrowsePanel state={state.data} onReview={setReview} find={queryFind} search={browseSearch} kind={browseKind} onKind={setBrowseKind} onSources={() => setSourcesOpen(true)} />
      )}

      <Sheet open={openPack !== null} onClose={() => setOpen(null)} title={openPack?.name ?? ''} description={openPack ? packByline(openPack) : undefined} size="lg" className="pk-sheet">
        {openPack && <PackDetail pack={openPack} onReview={setReview} focusKey={queryPack === openPack.id ? queryKey : null} audited={policy.audit} />}
      </Sheet>
      <ReviewSheet
        review={review}
        onClose={() => setReview(null)}
        onInstalled={(pack) => {
          setView('yours')
          setOpen(pack.id)
        }}
      />
      <NewPackDialog open={building} onClose={() => setBuilding(false)} />
      {policy.sideloading && <LinkDialog open={linkOpen} onClose={() => setLinkOpen(false)} onReview={setReview} />}
      {!policy.indexesLocked && <SourcesDialog open={sourcesOpen} onClose={() => setSourcesOpen(false)} state={state.data ?? null} />}
    </DestinationFrame>
  )
}

/** Installed packs as one bordered list, under a heading when other sections share the page. */
function PackList({ id, title, label, packs, busy, onDetails, onOpen }: { id: string; title: string | null; label: string; packs: PackSummary[]; busy: string | null; onDetails(id: string): void; onOpen(pack: PackSummary): void }): ReactElement {
  return (
    <section className="pk-section" aria-labelledby={title ? id : undefined} aria-label={title ? undefined : label}>
      {title && (
        <h2 className="pk-section__title" id={id}>
          {title}
        </h2>
      )}
      <ul className="pk-rows" aria-label={label}>
        {packs.map((p) => (
          <PackRow key={p.id} pack={p} busy={busy === `open:${p.id}`} onDetails={() => onDetails(p.id)} onOpen={() => onOpen(p)} />
        ))}
      </ul>
    </section>
  )
}

/**
 * One installed pack (PK-02): its type, its name and one line (what needs you
 * when something does, then what it does, or what it is and who made it), and
 * Open when it has one thing to open.
 * The row opens its sheet, where it turns on or off and everything else lives.
 */
function PackRow({ pack, busy, onDetails, onOpen }: { pack: PackSummary; busy: boolean; onDetails(): void; onOpen(): void }): ReactElement {
  const kind = packKind(pack)
  const status = rowStatus(pack)
  const opens = cardOpens(pack)
  // Open works on a pack that is off (it turns on); only one that can't run says no.
  const openable = pack.problems.length === 0 && !(pack.enabled && pack.waiting.length > 0)
  const about = pack.description || packByline(pack)
  return (
    <li className={cx('pk-row', !pack.enabled && 'pk-row--off')} data-kind={kind}>
      <button type="button" className="pk-row__main" onClick={onDetails} aria-label={t('packs.tile.details', { name: pack.name })}>
        <KindIcon kind={kind} />
        <span className="pk-row__text">
          <span className="pk-row__name">{pack.name}</span>
          <span className="pk-row__line">
            {status && <span className={cx('pk-row__status', `pk-row__status--${status.tone ?? 'neutral'}`)}>{t(status.key, status.vars)}</span>}
            {status && about ? ' · ' : ''}
            {about}
          </span>
        </span>
      </button>
      {opens && (
        <Button size="sm" variant="secondary" disabled={!openable} loading={busy} onClick={onOpen}>
          {t('packs.row.open')}
        </Button>
      )}
    </li>
  )
}

/** A pack with a newer version: what the new one asks, and Update…, which opens the review. */
function UpdateRow({ pack, busy, onReview, onDetails }: { pack: PackSummary; busy: boolean; onReview(): void; onDetails(): void }): ReactElement | null {
  const update = pack.update
  if (!update) return null
  return (
    <li className="pk-row" data-kind={packKind(pack)}>
      <button type="button" className="pk-row__main" onClick={onDetails} aria-label={t('packs.tile.details', { name: pack.name })}>
        <KindIcon kind={packKind(pack)} />
        <span className="pk-row__text">
          <span className="pk-row__name">{pack.name}</span>
          <span className="pk-row__line">{update.added.length > 0 ? t('packs.updates.asks', { version: update.version }) : t('packs.updates.ready', { version: update.version })}</span>
        </span>
      </button>
      <Button size="sm" variant="primary" loading={busy} onClick={onReview}>
        {t('packs.updates.button')}
      </Button>
    </li>
  )
}

/** A pack being built: whether it's ready, who built it and when, Review and install, and the rest in a menu. */
function DraftRow({ draft: d, busy, run, onReview, ai }: { draft: PackDraftSummary; busy: string | null; run(what: string, action: () => Promise<unknown>): Promise<void>; onReview(review: PackReview): void; /** ST-71: the Studio holds the draft's Creator chat, so it needs AI. */ ai: boolean }): ReactElement {
  const toast = useToast()
  const confirm = useConfirm()
  const broken = d.problems.length > 0
  const more = async (anchor: HTMLElement): Promise<void> => {
    const choice = await showMenu(
      [
        { id: 'export', label: t('packs.detail.export'), enabled: !broken },
        { id: 'reveal', label: t('packs.drafts.reveal') },
        { id: 'sep', label: '', type: 'separator' },
        { id: 'delete', label: t('packs.drafts.delete'), danger: true },
      ],
      anchor,
    )
    if (choice === 'export') await run(`export:${d.id}`, async () => (await call('packs', 'exportPack', d.id, 'draft')) && toast.show({ message: t('packs.exported') }))
    else if (choice === 'reveal') await run(`reveal:${d.id}`, () => call('packs', 'revealDraft', d.id))
    else if (choice === 'delete' && (await confirm({ title: t('packs.drafts.deleteTitle', { name: d.name }), message: t('packs.drafts.deleteMessage'), destructive: true }))) await run(`delete:${d.id}`, () => call('packs', 'removeDraft', d.id))
  }
  return (
    <li className="pk-draft">
      <span className="pk-draft__icon" aria-hidden="true">
        <Wand2 />
      </span>
      <span className="pk-draft__text">
        <span className="pk-draft__name">
          {d.name}
          {broken ? (
            <Badge tone="danger">{t('packs.drafts.problems', { count: d.problems.length })}</Badge>
          ) : d.installedSame ? (
            <Badge tone="success">{t('packs.drafts.installed')}</Badge>
          ) : (
            <Badge tone="success">{t('packs.drafts.ready')}</Badge>
          )}
          {d.installedVersion && !d.installedSame && <Badge tone="info">{t('packs.drafts.replaces', { version: d.installedVersion })}</Badge>}
        </span>
        <span className="pk-draft__line">
          {d.builtBy ? `${t('packs.drafts.builtBy', { name: d.builtBy })} · ` : ''}
          <RelativeTime value={d.updatedAt} />
        </span>
        {broken && (
          <details className="pk-draft__problems">
            <summary>{t('packs.drafts.showProblems')}</summary>
            <ul>
              {d.problems.slice(0, 8).map((p) => (
                <li key={p} className="pk-mono">
                  {p}
                </li>
              ))}
            </ul>
          </details>
        )}
      </span>
      <span className="pk-draft__actions">
        {broken ? (
          ai && (
            <Button size="sm" variant="secondary" icon={<Wand2 />} loading={busy === `edit:${d.id}`} onClick={() => void run(`edit:${d.id}`, () => openStudio(d.id))}>
              {t('packs.drafts.fix')}
            </Button>
          )
        ) : (
          <>
            {/* docs/studio.md: the draft running beside its chat, with its files, changes and checks. */}
            {ai && (
              <Button size="sm" variant="secondary" loading={busy === `edit:${d.id}`} onClick={() => void run(`edit:${d.id}`, () => openStudio(d.id))}>
                {t('studio.packs.open')}
              </Button>
            )}
            <Button size="sm" variant="primary" loading={busy === `review:${d.id}`} onClick={() => void run(`review:${d.id}`, async () => onReview(await call('packs', 'reviewDraft', d.id)))}>
              {t('packs.drafts.review')}
            </Button>
          </>
        )}
        <IconButton size="sm" label={t('packs.drafts.more', { name: d.name })} icon={<MoreHorizontal />} aria-haspopup="menu" onClick={(e) => void more(e.currentTarget)} />
      </span>
    </li>
  )
}

function NewPackDialog({ open, onClose }: { open: boolean; onClose(): void }): ReactElement {
  const id = useId()
  const toast = useToast()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const start = async (): Promise<void> => {
    setBusy(true)
    try {
      await call('packs', 'startBuild', text.trim())
      setText('')
      onClose()
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('packs.new.title')}
      description={t('packs.new.description')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('packs.review.cancel')}
          </Button>
          <Button variant="primary" icon={<Wand2 />} loading={busy} disabled={!text.trim()} onClick={() => void start()}>
            {t('packs.new.build')}
          </Button>
        </>
      }
    >
      <label className="pk-block__title" htmlFor={`${id}-what`}>
        {t('packs.new.label')}
      </label>
      <TextArea id={`${id}-what`} rows={5} value={text} placeholder={t('packs.new.placeholder')} onChange={(e) => setText(e.target.value)} />
    </Dialog>
  )
}

/** Add › From a link…: the address of a shared file, then its review. */
function LinkDialog({ open, onClose, onReview }: { open: boolean; onClose(): void; onReview(review: PackReview): void }): ReactElement {
  const id = useId()
  const [link, setLink] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault()
    const target = link.trim()
    if (!target) return
    setError(null)
    setBusy(true)
    try {
      onReview(await call('packs', 'reviewLink', target))
      setLink('')
      onClose()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('packs.link.label')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('packs.review.cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!link.trim()} onClick={() => void submit()}>
            {t('packs.link.button')}
          </Button>
        </>
      }
    >
      <form className="pk-dialog-form" onSubmit={(e) => void submit(e)}>
        <TextInput
          id={`${id}-link`}
          value={link}
          placeholder="https://"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
          aria-label={t('packs.link.label')}
          invalid={Boolean(error)}
          aria-describedby={`${id}-link-hint`}
          onChange={(e) => {
            setLink(e.target.value)
            setError(null)
          }}
        />
        <p className={cx('pk-small', error ? 'pk-error' : 'pk-muted')} id={`${id}-link-hint`} role={error ? 'alert' : undefined}>
          {error ?? t('packs.link.hint')}
        </p>
      </form>
    </Dialog>
  )
}

/** Browse › Sources: the community indexes you added, and a field to add one. */
function SourcesDialog({ open, onClose, state }: { open: boolean; onClose(): void; state: PacksState | null }): ReactElement {
  const id = useId()
  const [address, setAddress] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const add = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault()
    if (!address.trim()) return
    setError(null)
    setBusy(true)
    try {
      await call('packs', 'addIndex', address.trim())
      setAddress('')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const indexes = state?.indexes ?? []
  return (
    <Dialog open={open} onClose={onClose} title={t('packs.sources.title')} description={t('packs.sources.description')} footer={<Button variant="secondary" onClick={onClose}>{t('packs.sources.done')}</Button>}>
      {indexes.length > 0 && (
        <ul className="pk-things" aria-label={t('packs.browse.indexes')}>
          {indexes.map((index) => (
            <li key={index.url} className="pk-thing">
              <span className="pk-thing__text">
                {index.name ?? index.url}
                <span className="pk-thing__kind">{index.lastError ? t('packs.browse.indexError', { error: index.lastError }) : index.url}</span>
              </span>
              <IconButton size="sm" icon={<Trash2 />} label={t('packs.browse.remove', { name: index.name ?? index.url })} onClick={() => void call('packs', 'removeIndex', index.url)} />
            </li>
          ))}
        </ul>
      )}
      <form className="pk-dialog-form" onSubmit={(e) => void add(e)}>
        <label className="pk-block__title" htmlFor={`${id}-index`}>
          {t('packs.browse.addLabel')}
        </label>
        <div className="pk-row-form">
          <TextInput id={`${id}-index`} className="pk-row-form__input" value={address} placeholder="https://" spellCheck={false} inputMode="url" invalid={Boolean(error)} aria-describedby={`${id}-index-hint`} onChange={(e) => setAddress(e.target.value)} />
          <Button type="submit" variant="secondary" loading={busy} disabled={!address.trim()}>
            {t('packs.browse.add')}
          </Button>
        </div>
        <p className={cx('pk-small', error ? 'pk-error' : 'pk-muted')} id={`${id}-index-hint`} role={error ? 'alert' : undefined}>
          {error ?? t('packs.browse.hint')}
        </p>
      </form>
    </Dialog>
  )
}

function BrowsePanel({ state, onReview, find, search, kind, onKind, onSources }: { state: PacksState; onReview(review: PackReview): void; find?: string | null; search: string; kind: BrowseKind; onKind(kind: BrowseKind): void; onSources(): void }): ReactElement {
  const toast = useToast()
  const [entries, setEntries] = useState<PackIndexEntry[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    setBusy('load')
    try {
      setEntries(await call('packs', 'browse'))
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }
  // Read again whenever the indexes change (Sources adds or removes one).
  const indexKey = state.indexes.map((i) => i.url).join(' ')
  useEffect(() => {
    if (state.indexes.length > 0) void load()
    else setEntries(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indexKey])

  // What Open on a card does for a pack that is here: its first app, else its first world.
  const openerFor = (id: string): (() => void) | undefined => {
    const p = state.packs.find((x) => x.id === id)
    const fail = (err: unknown): void => {
      toast.show({ tone: 'error', message: errorText(err) })
    }
    if (p?.apps[0]) return () => void call('packs', 'openApp', p.id, p.apps[0]!.id).catch(fail)
    if (p?.worlds[0]) return () => void call('packs', 'openWorld', p.worlds[0]!.ref).catch(fail)
    return undefined
  }

  // A private index (the organisation's): sign in, then read it.
  const signIn = async (url: string): Promise<void> => {
    setBusy(`signin:${url}`)
    try {
      await call('packs', 'signInIndex', url)
      await load()
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }

  const addCommunity = async (): Promise<void> => {
    setBusy('add')
    try {
      await call('packs', 'addIndex', (DEFAULT_PACK_INDEXES[0] as { url: string }).url)
    } catch (err) {
      toast.show({ tone: 'error', message: errorText(err) })
    } finally {
      setBusy(null)
    }
  }

  const matches = entries ? filterBrowse(entries, kind, search).filter((e) => !(isFeaturedPackId(e.id) && e.indexUrl === DEFAULT_PACK_INDEXES[0]?.url)) : []
  return (
    <div className="pk-view">
      {/* PK-20: Atelier's own packs first; the community index lists them too, so they're left out below. */}
      {(kind === 'all' || kind === 'app') && <FeaturedPacks state={state} search={search} onReview={onReview} />}
      {state.policy.indexesLocked && <p className="pk-muted pk-small">{t('packs.policy.indexesLocked')}</p>}
      {state.indexes.map((index) =>
        index.signIn && !index.signIn.signedIn ? (
          <Notice
            key={index.url}
            tone="info"
            action={
              <Button size="sm" variant="primary" loading={busy === `signin:${index.url}`} onClick={() => void signIn(index.url)}>
                {t('packs.signIns.signIn')}
              </Button>
            }
          >
            {t('packs.browse.signInNeeded', { name: index.name ?? index.url, issuer: index.signIn.issuer })}
          </Notice>
        ) : null,
      )}
      {find && (state.indexes.length === 0 || (entries !== null && !entries.some((e) => e.id === find) && filterBrowse(entries, 'all', find).length === 0)) && (
        <Notice tone="info">{t('packs.browse.notListed', { id: find })}</Notice>
      )}
      {state.indexes.length === 0 ? (
        <DestinationEmpty
          icon={<Globe />}
          title={t('packs.browse.empty.title')}
          description={t('packs.browse.empty.body')}
          primary={
            !state.policy.indexesLocked && DEFAULT_PACK_INDEXES[0] ? (
              <Button variant="primary" loading={busy === 'add'} onClick={() => void addCommunity()}>
                {t('packs.browse.addCommunity')}
              </Button>
            ) : undefined
          }
          secondary={
            !state.policy.indexesLocked ? (
              <Button variant="secondary" onClick={onSources}>
                {t('packs.sources.addOther')}
              </Button>
            ) : undefined
          }
        />
      ) : entries === null ? (
        <SkeletonRows rows={3} label={t('packs.page.loading')} />
      ) : entries.length === 0 && state.indexes.every((i) => i.lastError) ? (
        <ErrorState title={t('packs.browse.offline')} message={state.indexes[0]?.lastError ?? ''} onRetry={() => load()} />
      ) : entries.length === 0 ? (
        <p className="pk-muted">{t('packs.browse.none')}</p>
      ) : (
        <>
          <div className="pk-chips" role="group" aria-label={t('packs.browse.kindFilter')}>
            {(['all', 'app', 'world', 'pack'] as const).map((k) => (
              <FilterChip key={k} label={t(`packs.browse.kind.${k}`)} pressed={kind === k} onClick={() => onKind(k)} />
            ))}
          </div>
          {matches.length === 0 ? (
            <p className="pk-muted">{t('packs.browse.noMatch')}</p>
          ) : (
            <ul className="pk-browse" aria-label={t('packs.tab.browse')}>
              {matches.map((e) => (
                <BrowseCard
                  key={`${e.indexUrl}:${e.id}`}
                  entry={e}
                  busy={busy === `install:${e.id}`}
                  onOpen={openerFor(e.id)}
                  onInstall={() =>
                    void (async () => {
                      setBusy(`install:${e.id}`)
                      try {
                        onReview(await call('packs', 'reviewIndexEntry', e.indexUrl, e.id))
                      } catch (err) {
                        toast.show({ tone: 'error', message: errorText(err) })
                      } finally {
                        setBusy(null)
                      }
                    })()
                  }
                />
              ))}
            </ul>
          )}
          <div className="pk-foot-row">
            <Button size="sm" variant="ghost" icon={<RefreshCw />} loading={busy === 'load'} onClick={() => void load()}>
              {t('packs.browse.refresh')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
