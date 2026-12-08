/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Prompt tracking (OpenSEO's AI visibility page): how often AI answers name and cite you, per prompt, engine and
// competitor, and over time. While a check runs, the open page moves it on too, so it finishes while you watch.
import { barChart, lineChart } from '../../core/chart.js'
import { formatDate, formatMoney, plural, t, wordsFor } from '../../core/i18n.js'
import { countries, country, languageLabel, languages } from '../../core/markets.js'
import { dataTable, saveFile } from '../../core/table.js'
import { badge, button, checkbox, confirmCost, dialog, empty, errorText, externalLink, field, h, input, notice, pageHead, progress, section, segmented, select, stats, tabs, textarea, toast, toggle } from '../../core/ui.js'
import { applyContextUpdates, loadContext } from '../context/logic.js'
import { engineName, openAnswer, outcome, rate, style } from './answer.js'
import { activePrompts, advanceRun, checkRuns, estimate, getTracker, isActive, listPrompts, promptHistory, runAnswers, saveTracker, setSchedule, startRun, topicsOf, trackerBrands, trendFor, usableEngines } from './logic.js'
import { generatePrompts } from './lookups.js'
import { ENGINES, engineMissesCountry } from './match.js'
import { answersJson, coverage, exportCsv, filterRows, pct, promptRows, rowOf, shareOfVoice, sourceRows, suggestedCompetitors, summarizeBrands } from './results.js'

await wordsFor(import.meta.url)

const SKIPPED = { PROVIDER_NOT_CONFIGURED: 'Add your DataForSEO key.', INSUFFICIENT_CREDITS: 'DataForSEO refused the payment; check your balance.', NO_ACTIVE_PROMPTS: 'There are no active prompts.' }
const INTERVALS = [{ value: 'daily', label: t('Daily') }, { value: 'weekly', label: t('Weekly') }, { value: 'monthly', label: t('Monthly') }]

/** Prompts typed one per line, a topic, and drafts from the person's model. */
function promptForm(pid, topics, engines) {
  const lines = () => area.value.split('\n').map((x) => x.trim()).filter(Boolean)
  const hint = h('p.ax-hint')
  const cost = () => (hint.textContent = lines().length ? t('{n} prompts, about {cost} more per check.', { n: lines().length, cost: formatMoney(estimate(lines().map((text) => ({ text })), engines).costUsd) }) : '')
  const area = textarea({ rows: 6, placeholder: t('One prompt per line, the way people ask an AI assistant'), oninput: cost })
  const topic = input({ list: 'seo-ai-topics', placeholder: t('General') })
  const suggest = button(t('Suggest prompts'), { small: true, icon: 'sparkle', onclick: async () => {
    suggest.disabled = true
    try {
      const out = await generatePrompts(pid, { topic: topic.value.trim() || null, excludePrompts: lines() })
      area.value = [...lines(), ...out.prompts].join('\n')
      topic.value = out.topic
      cost()
    } catch (err) {
      toast(errorText(err), 'danger')
    }
    suggest.disabled = false
  } })
  const node = h('div.seo-form', field(t('Prompts'), area), h('div.ax-cluster', suggest, h('span.ax-hint', t('Drafted by your model from the project context.'))), field(t('Topic'), topic), h('datalist#seo-ai-topics', topics.map((x) => h('option', { value: x }))), hint)
  return { node, prompts: () => lines().map((text) => ({ text, topic: topic.value.trim() || undefined })) }
}

/** No tracker yet: topics drafted from the website, typed prompts, engines. */
async function setup(root, ctx) {
  const pid = ctx.project.id
  const suggested = ((await loadContext(pid)).suggestedTopics ?? []).slice(0, 10)
  const picked = new Set()
  const engines = new Set(['chatgpt', 'gemini'])
  const form = promptForm(pid, [], [...engines])
  const start = async () => {
    const prompts = [...[...picked].flatMap((tp) => tp.prompts.map((text) => ({ text, topic: tp.name }))), ...form.prompts()]
    if (!prompts.length) return toast(t('Add or pick some prompts first.'), 'warning')
    try {
      await saveTracker(pid, { engines: [...engines], prompts })
      ctx.refresh()
    } catch (err) {
      toast(errorText(err), 'danger')
    }
  }
  root.append(
    pageHead(t('Prompt tracking'), t('How AI answers the questions your customers ask, and whether they name you or cite your site.')),
    suggested.length
      ? section(t('Topics from your website'), t('Track the prompts of the topics you pick.'), suggested.map((tp) => checkbox(`${tp.name} (${plural(tp.prompts.length, '{n} prompt', '{n} prompts')})`, false, (on) => (on ? picked.add(tp) : picked.delete(tp)))))
      : notice([t('Draft topics and prompts from your website first, or type your own below.'), ' ', h('a', { href: ctx.href('project-settings', 'setup') }, t('Set up from your website'))]),
    section(t('Your own prompts'), null, form.node),
    section(t('Engines'), t('Each prompt is asked on each engine at every check. You pay DataForSEO per answer.'), h('div.ax-cluster', ENGINES.map((e) => checkbox(engineName(e), engines.has(e), (on) => (on ? engines.add(e) : engines.delete(e)))))),
    h('div', button(t('Start tracking'), { primary: true, onclick: start })),
  )
}

export default async function render(root, ctx) {
  style()
  const pid = ctx.project.id
  const [tracker, prompts, runs] = await Promise.all([getTracker(pid), listPrompts(pid), checkRuns(pid)])
  if (!tracker) return setup(root, ctx)
  const engines = usableEngines(tracker)
  const running = runs.find(isActive)
  const run = runs.find((r) => r.id === ctx.route.query.run) ?? runs.find((r) => r.trigger !== 'manual' && !isActive(r)) ?? runs.find((r) => !isActive(r)) ?? null
  const where = `${country(tracker.locationCode)?.label ?? tracker.locationCode} · ${languageLabel(tracker.languageCode)}`
  const when = tracker.enabled ? t('{interval}, next {date}', { interval: t(INTERVALS.find((i) => i.value === tracker.scheduleInterval)?.label ?? ''), date: formatDate(tracker.nextCheckAt) }) : t('Scheduled checks are off')
  // Queued answers are cheap and arrive over minutes; live ones cost more and come in while you watch (OpenSEO's Run now).
  const runNow = async () => {
    const e = estimate(activePrompts(prompts), engines)
    const minutes = Math.ceil((Math.ceil(e.answers / 6) * 25) / 60)
    const how = await dialog({ title: t('Run now'), body: h('div.ax-stack',
      h('p', t('Ask every active prompt on {engines} now: {n} answers.', { engines: engines.map(engineName).join(', '), n: e.answers })),
      h('p', h('strong', t('Queued')), ' · ', t('about {cost}, answers arrive over a few minutes.', { cost: formatMoney(e.costUsd) })),
      h('p', h('strong', t('Live')), ' · ', plural(minutes, 'about {cost}, ready in about a minute while Atelier is open.', 'about {cost}, ready in about {n} minutes while Atelier is open.', { cost: formatMoney(e.liveCostUsd) })),
      h('p.ax-hint', t('This uses DataForSEO credits.'))),
    actions: [{ label: t('Cancel'), value: false }, { label: t('Live'), value: 'live' }, { label: t('Queued'), primary: true, value: 'queued' }] })
    if (!how) return
    try {
      ctx.go(`prompts?run=${(await startRun(pid, { live: how === 'live', maxCostUsd: how === 'live' ? e.liveCostUsd : e.costUsd })).id}`)
    } catch (err) {
      toast(errorText(err), 'danger')
    }
  }
  root.append(pageHead(t('Prompt tracking'), `${engines.map(engineName).join(', ')} · ${where} · ${when}`,
    button(t('Add prompts'), { icon: 'plus', onclick: () => addPrompts(ctx, prompts, engines) }),
    button(t('Settings'), { icon: 'gear', onclick: () => settings(ctx, tracker, prompts, runs) }),
    button(t('Run now'), { primary: true, icon: 'play', disabled: Boolean(running), onclick: runNow })))
  if (tracker.enabled && tracker.lastSkipReason) root.append(notice(`${t('The last scheduled check didn’t start.')} ${t(SKIPPED[tracker.lastSkipReason] ?? 'Try Run now to see why.')}`, 'warning'))
  let timer = 0
  let left = false
  if (running) {
    const box = h('div')
    root.append(box)
    const tick = async () => {
      const res = await advanceRun(running.id, { deadline: Date.now() + 8000 }).catch(() => null)
      const r = res?.run ?? running
      if (left) return
      if (!isActive(r)) return ctx.refresh()
      const got = (await runAnswers(r.id)).filter((a) => a.status !== 'pending').length
      box.replaceChildren(notice(progress(got, r.expected, t('Checking: {got} of {all} answers in. It carries on in the background if you leave.', { got, all: r.expected })), 'accent'))
      // Live answers left over go on at once; queued ones are read again in a while.
      timer = setTimeout(tick, res?.left ? 1000 : 12_000)
    }
    void tick()
  }
  const stop = () => {
    left = true
    clearTimeout(timer)
  }
  if (!run) {
    root.append(empty('sparkle', t('No results yet'), t('{n} prompts on {engines}. Run a check now, or wait for the first scheduled one.', { n: activePrompts(prompts).length, engines: engines.map(engineName).join(', ') })))
    return stop
  }
  const [answers, brands, trendData] = await Promise.all([runAnswers(run.id), trackerBrands(pid), trendFor(pid)])
  const all = answers.map(rowOf)
  const byId = new Map(answers.map((a) => [a.id, a]))
  const view = { topic: null, branded: 'neutral', competitorGap: false }
  const body = h('div.ax-stack')
  const draw = () => body.replaceChildren(...results(ctx, { run, runs, prompts, all, byId, brands, trendData, view }))
  const topics = [...new Set(all.map((r) => r.topic))]
  const file = `ai-visibility-${new Date(run.at).toISOString().slice(0, 10)}`
  root.append(
    h('div.ax-cluster.seo-ai-bar',
      h('strong', t('Check of {date}', { date: formatDate(run.at, { time: true }) })),
      run.trigger === 'manual' ? badge(t(run.live ? 'Run now, live' : 'Run now')) : null,
      topics.length > 1 ? select([{ value: '', label: t('All topics') }, ...topics.map((x) => ({ value: x, label: x }))], '', (v) => ((view.topic = v || null), draw())) : null,
      segmented([{ value: 'neutral', label: t('Unbranded prompts') }, { value: 'branded', label: t('Branded') }, { value: 'all', label: t('All') }], 'neutral', (v) => ((view.branded = v), draw())),
      checkbox(t('Only where a competitor beats you'), false, (v) => ((view.competitorGap = v), draw())),
      button(t('Export CSV'), { small: true, ghost: true, icon: 'download', onclick: () => saveFile(`${file}.csv`, exportCsv(answers)) }),
      button(t('Export JSON'), { small: true, ghost: true, icon: 'download', onclick: () => saveFile(`${file}.json`, JSON.stringify({ runId: run.id, startedAt: new Date(run.at).toISOString(), trigger: run.trigger, live: Boolean(run.live), locationCode: run.locationCode, languageCode: run.languageCode, brands: run.brands, answers: answersJson(answers) }, null, 2)) })),
    body)
  draw()
  return stop
}

/** The results of one check in the chosen scope: stats, trend, engines, then prompts, competitors, sources and checks. */
function results(ctx, { run, runs, prompts, all, byId, brands, trendData, view }) {
  const scoped = filterRows(all, view.topic ? { topic: view.topic, branded: view.branded } : { branded: view.branded })
  const rows = view.competitorGap ? filterRows(scoped, { branded: 'all', competitorGap: true }) : scoped
  const cov = coverage(scoped)
  const answered = rows.filter((r) => r.answerStatus === 'answered')
  const own = (r) => r.brands.find((b) => b.own)
  const rateOf = (rs, k) => pct(rs.filter((r) => own(r)?.[k]).length, rs.length)
  const plain = !view.topic && view.branded === 'neutral' && !view.competitorGap && run.id === runs.find((r) => r.trigger !== 'manual' && r.cells)?.id
  const sov = shareOfVoice(rows)
  const open = (row) => openAnswer(byId.get(row.id), run.brands)
  const cell = (row) => (row ? h('button.seo-ai-cell', { type: 'button', onclick: () => open(row) }, outcome(row)) : outcome(null))
  const used = ENGINES.filter((e) => all.some((r) => r.engine === e))
  const tracked = prompts.filter((p) => !p.archived && (!view.topic || p.topic === view.topic))
  const listed = promptRows(view.competitorGap ? tracked.filter((p) => rows.some((r) => r.promptId === p.id)) : tracked, rows).filter((p) => view.branded === 'all' || p.branded === (view.branded === 'branded'))
  const edit = (patch) => saveTracker(ctx.project.id, patch).then(() => ctx.refresh(), (err) => toast(errorText(err), 'danger'))
  const citations = new Map([...byId].map(([id, a]) => [id, a.citations ?? []]))
  // Other sites the whole check cites most, one click from being tracked as competitors (OpenSEO's suggestions).
  const addRival = (domain) => applyContextUpdates(ctx.project.id, [{ addCompetitors: [{ domain }] }]).then(() => (toast(t('{domain} added as a competitor.', { domain }), 'success'), ctx.refresh()), (err) => toast(errorText(err), 'danger'))
  const suggested = suggestedCompetitors(all, citations, brands)
  const tables = [
    { id: 'prompts', label: t('Prompts'), count: listed.length, render: (p) => p.append(dataTable({
      name: 'prompts', rows: listed, selectable: true, onRow: (row) => history(ctx, row, brands),
      columns: [
        { key: 'text', label: t('Prompt'), wrap: true, render: (r) => [r.text, r.paused ? [' ', badge(t('Paused'))] : null, r.branded ? [' ', badge(t('Branded'))] : null] },
        { key: 'topic', label: t('Topic') },
        ...used.map((e) => ({ key: e, label: engineName(e), value: (r) => r.byEngine[e]?.status ?? '', render: (r) => cell(r.byEngine[e]) })),
        { key: 'mentionRate', label: t('Named'), num: true, render: (r) => rate(r.mentionRate) },
        { key: 'competitors', label: t('Competitors named'), value: (r) => r.competitors.map((c) => c.name).join(', ') },
      ],
      actions: [
        { label: t('Pause'), run: (sel) => edit({ prompts: sel.map((p) => ({ id: p.id, text: p.text, paused: true })) }) },
        { label: t('Resume'), run: (sel) => edit({ prompts: sel.map((p) => ({ id: p.id, text: p.text, paused: false })) }) },
        { label: t('Archive'), run: (sel) => edit({ archivePromptIds: sel.map((p) => p.id) }) },
      ],
    }).node) },
    { id: 'competitors', label: t('Competitors'), render: (p) => p.append(dataTable({
      name: 'competitors', rows: summarizeBrands(rows), rowKey: (r) => r.domain,
      columns: [
        { key: 'name', label: t('Brand'), render: (r) => [r.name, ' ', h('span.ax-muted.ax-small', r.domain), r.own ? [' ', badge(t('You'), 'accent')] : null] },
        { key: 'mentions', label: t('Named'), num: true },
        { key: 'rate', label: t('Named in'), num: true, value: (r) => pct(r.mentions, r.answers), render: (r) => rate(pct(r.mentions, r.answers)) },
        { key: 'citations', label: t('Cited'), num: true },
        { key: 'position', label: t('Average position'), num: true, value: (r) => (r.positionCount ? Math.round((r.positionTotal / r.positionCount) * 10) / 10 : null) },
      ],
    }).node, suggested.length ? section(t('Suggested competitors'), t('Other sites AI answers cite most for your prompts.'), h('ul.seo-ai-list', suggested.map((s) => h('li', h('strong', s.domain), h('span.ax-muted.ax-small', plural(s.answerCount, 'Cited in {n} answer', 'Cited in {n} answers')), button(t('Add'), { small: true, ghost: true, icon: 'plus', onclick: () => addRival(s.domain) }))))) : '') },
    { id: 'sources', label: t('Sources'), render: (p) => {
      const show = (groupBy) => p.replaceChildren(segmented([{ value: 'url', label: t('Pages') }, { value: 'domain', label: t('Sites') }], groupBy, show), dataTable({
        name: 'sources', rows: sourceRows(rows, citations, { groupBy }), rowKey: (r) => r.key, filters: [{ key: 'ownership', type: 'choice', label: t('Owner') }],
        columns: [
          { key: 'key', label: groupBy === 'url' ? t('Page') : t('Site'), wrap: true, render: (r) => (r.url ? externalLink(r.url, r.title || r.url) : r.domain) },
          { key: 'ownership', label: t('Owner'), value: (r) => t({ own: 'You', competitor: 'Competitor', other: 'Other' }[r.ownership]) },
          { key: 'answerCount', label: t('Answers'), num: true },
          { key: 'promptCount', label: t('Prompts'), num: true },
          { key: 'engines', label: t('Engines'), value: (r) => r.engines.map((x) => engineName(x.engine)).join(', ') },
        ],
      }).node)
      show('url')
    } },
    { id: 'checks', label: t('Checks'), count: runs.length, render: (p) => p.append(dataTable({
      name: 'checks', rows: runs, search: false, onRow: (r) => ctx.go(`prompts?run=${r.id}`),
      columns: [
        { key: 'at', label: t('Started'), render: (r) => [formatDate(r.at, { time: true }), r.id === run.id ? [' ', badge(t('Shown'), 'accent')] : null] },
        { key: 'trigger', label: t('How'), value: (r) => t(r.live ? 'Run now, live' : { manual: 'Run now', scheduled: 'Scheduled', baseline: 'First check' }[r.trigger] ?? r.trigger) },
        { key: 'status', label: t('Status'), value: (r) => t({ queued: 'Waiting', running: 'Running', completed: 'Done', partial: 'Partly done', failed: 'Failed' }[r.status] ?? r.status) },
        { key: 'answers', label: t('Answers'), value: (r) => (r.tally ? `${r.tally.completed}/${r.tally.expected}` : `–/${r.expected}`) },
        { key: 'costUsd', label: t('Cost'), num: true, render: (r) => formatMoney(r.costUsd) },
      ],
    }).node) },
  ]
  const trendHint = trendData.comparison === 'comparable' ? t('Last {n} days against the {n} before, on prompts asked in both.', { n: trendData.days }) : t('A change shows once two periods have comparable checks.')
  return [
    stats([
      { label: t('Named in answers'), value: rate(rateOf(answered, 'mentioned')), delta: plain ? trendData.mentions.change : null },
      { label: t('Your site cited'), value: rate(rateOf(answered, 'cited')), delta: plain ? trendData.citations.change : null },
      { label: t('Share of voice'), value: rate(sov?.share), hint: sov ? t('#{rank} of {n} brands', { rank: sov.rank, n: sov.brands }) : null },
      { label: t('Answers'), value: `${cov.completed + cov.noAnswer}/${cov.expected}`, hint: cov.failed ? plural(cov.failed, '{n} failed', '{n} failed') : null },
    ]),
    h('div.seo-grid2',
      section(t('Over time'), trendHint, lineChart({ label: t('Over time'), yMax: 100, format: (v) => `${Math.round(v)}%`, series: [{ name: t('Named'), points: trendData.runs.map((r) => ({ x: r.createdAt, y: r.mentionRate })) }, { name: t('Cited'), points: trendData.runs.map((r) => ({ x: r.createdAt, y: r.citationRate })) }] })),
      section(t('By engine'), t('How often each engine names you.'), barChart({ horizontal: true, format: (v) => `${v}%`, bars: used.map((e) => ({ label: engineName(e), value: rateOf(answered.filter((r) => r.engine === e), 'mentioned') ?? 0 })) }))),
    tabs(tables).node,
  ]
}

/** One prompt's answers over every check, newest first. */
async function history(ctx, prompt, brands) {
  const answers = await promptHistory(ctx.project.id, prompt.id)
  const byId = new Map(answers.map((a) => [a.id, a]))
  dialog({ title: prompt.text, wide: true, body: dataTable({
    name: 'prompt-history', rows: answers.map(rowOf), search: false, onRow: (r) => openAnswer(byId.get(r.id), brands),
    columns: [
      { key: 'collectedAt', label: t('Date'), value: (r) => byId.get(r.id).at, render: (r) => formatDate(byId.get(r.id).at, { time: true }) },
      { key: 'engine', label: t('Engine'), value: (r) => engineName(r.engine) },
      { key: 'status', label: t('Result'), render: outcome },
    ],
  }).node })
}

async function addPrompts(ctx, prompts, engines) {
  const form = promptForm(ctx.project.id, topicsOf(prompts), engines)
  if ((await dialog({ title: t('Add prompts'), body: form.node, actions: [{ label: t('Cancel'), value: false }, { label: t('Save'), primary: true, value: true }] })) !== true || !form.prompts().length) return
  saveTracker(ctx.project.id, { prompts: form.prompts() }).then(() => ctx.refresh(), (err) => toast(errorText(err), 'danger'))
}

/** Engines, market, schedule, notifications and other names for your brand, with what it costs a month. */
async function settings(ctx, tracker, prompts, runs) {
  const s = { engines: [...tracker.engines], locationCode: tracker.locationCode, languageCode: tracker.languageCode, enabled: tracker.enabled, scheduleInterval: tracker.scheduleInterval, hour: tracker.scheduleTime?.hour ?? null, notify: Boolean(tracker.notify), aliases: (tracker.aliases ?? []).join(', ') }
  const usable = () => s.engines.filter((e) => !engineMissesCountry(e, s.locationCode))
  const costLine = h('p.ax-hint')
  const cost = () => {
    const e = estimate(activePrompts(prompts), usable(), s.scheduleInterval)
    costLine.textContent = t('About {check} a check, {month} a month on this schedule, paid to DataForSEO.', { check: formatMoney(e.costUsd), month: formatMoney(s.enabled ? e.monthlyCostUsd : 0) })
    return e.costUsd
  }
  const engineBox = h('div.ax-cluster')
  const drawEngines = () => engineBox.replaceChildren(...ENGINES.map((e) => checkbox(engineMissesCountry(e, s.locationCode) ? t('{engine} (not in this country)', { engine: engineName(e) }) : engineName(e), s.engines.includes(e), (on) => ((s.engines = on ? [...s.engines, e] : s.engines.filter((x) => x !== e)), cost()))))
  const lang = select(languages().map((l) => ({ value: l.code, label: l.label })), s.languageCode, (v) => (s.languageCode = v))
  drawEngines()
  cost()
  const body = h('div.seo-form',
    field(t('Engines'), engineBox),
    h('div.seo-grid2', field(t('Country'), select(countries().map((c) => ({ value: c.code, label: c.label })), s.locationCode, (v) => {
      s.locationCode = Number(v)
      lang.value = s.languageCode = country(v)?.languageCode ?? s.languageCode
      drawEngines()
      cost()
    })), field(t('Language'), lang)),
    toggle(t('Check on a schedule'), s.enabled, (v) => ((s.enabled = v), cost())),
    h('div.seo-grid2', field(t('How often'), segmented(INTERVALS, s.scheduleInterval, (v) => ((s.scheduleInterval = v), cost()))), field(t('Hour of the day'), input({ type: 'number', min: 0, max: 23, value: s.hour ?? '', onchange: (e) => (s.hour = e.target.value === '' ? null : Math.min(23, Math.max(0, Math.round(Number(e.target.value))))) }), t('Empty: about when it was turned on.'))),
    toggle(t('Tell me when a scheduled check finishes'), s.notify, (v) => (s.notify = v)),
    field(t('Other names for your brand'), input({ value: s.aliases, oninput: (e) => (s.aliases = e.target.value) }), t('Separated by commas, such as a short name or a product name.')),
    costLine)
  if ((await dialog({ title: t('Tracking settings'), body, actions: [{ label: t('Cancel'), value: false }, { label: t('Save'), primary: true, value: true }] })) !== true) return
  try {
    await saveTracker(ctx.project.id, { engines: s.engines, locationCode: s.locationCode, languageCode: s.languageCode, aliases: s.aliases.split(',') })
    const changed = s.enabled !== tracker.enabled || s.scheduleInterval !== tracker.scheduleInterval || s.hour !== (tracker.scheduleTime?.hour ?? null) || s.notify !== Boolean(tracker.notify)
    const first = s.enabled && !runs.some((r) => r.trigger !== 'manual')
    if (changed && (!first || (await confirmCost(t('Turning the schedule on runs a first check now.'), cost())))) await setSchedule(ctx.project.id, { enabled: s.enabled, scheduleInterval: s.scheduleInterval, scheduleTime: s.hour === null ? null : { hour: s.hour, minute: 0 }, notify: s.notify })
    ctx.refresh()
  } catch (err) {
    toast(errorText(err), 'danger')
  }
}
