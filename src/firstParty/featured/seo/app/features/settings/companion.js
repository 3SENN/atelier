/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Use with your companion (#/companion): how to ask, the skills with an example each, the services, and what costs money; the words are in companion.json.
import { t, wordsFor } from '../../core/i18n.js'
import { h, pageHead, replace, section, useStyle } from '../../core/ui.js'
import { askButton } from '../reports/page.js'

await wordsFor(import.meta.url)
useStyle(new URL('./style.css', import.meta.url).href)

export default async function render(root) {
  const { intro, howTo, costs, skills, services } = await (await fetch(new URL('./companion.json', import.meta.url))).json()
  replace(root,
    pageHead(t('Use with your companion'), t(intro)),
    section(t('How to ask'), null, howTo.map((p) => h('p', t(p)))),
    section(t('Skills'), t('Ready-made ways of working. Ask puts an example in a new chat, for you to change and send.'),
      h('ul.seo-settings-skills', skills.map(([name, about, example]) => h('li', h('code', `/${name}`), h('p', t(about)), h('div.ax-cluster', h('q', t(example)), askButton(t(example), t('Ask'))))))),
    section(t('What it can use'), t('The SEO app’s services, which only your companion calls.'),
      h('ul.seo-settings-list', services.map(([name, about]) => h('li', h('span', h('code', name), ' ', t(about)))))),
    section(t('Costs'), null, h('p', t(costs))))
}
