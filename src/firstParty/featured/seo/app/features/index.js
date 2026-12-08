/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The pack's pages, grouped as the sidebar shows them. Each page module is
// loaded the first time it opens, so the pack starts with the shell only.
// A page module exports `default async function render(root, ctx)`, where
// ctx is { project, route: { page, rest, query }, go(path), refresh() }, and
// may return a function that cleans up when the person leaves the page.

export const GROUPS = [
  { id: 'overview', label: 'Overview' },
  { id: 'research', label: 'Research' },
  { id: 'site', label: 'My site' },
  { id: 'ai', label: 'AI visibility' },
  { id: 'project', label: 'Project' },
]

export const PAGES = [
  { id: 'dashboard', group: 'overview', label: 'Dashboard', icon: 'home', load: () => import('./dashboard/page.js') },
  { id: 'keywords', group: 'research', label: 'Keyword research', icon: 'search', load: () => import('./keywords/page.js') },
  { id: 'saved', group: 'research', label: 'Saved keywords', icon: 'bookmark', load: () => import('./keywords/saved.js') },
  { id: 'serp', group: 'research', label: 'SERP analysis', icon: 'globe', load: () => import('./keywords/serp.js') },
  { id: 'domain', group: 'research', label: 'Domain overview', icon: 'chart', load: () => import('./domain/page.js') },
  { id: 'backlinks', group: 'research', label: 'Backlinks', icon: 'link', load: () => import('./backlinks/page.js') },
  { id: 'rank', group: 'site', label: 'Rank tracking', icon: 'trend', load: () => import('./rank/page.js') },
  { id: 'audit', group: 'site', label: 'Site audit', icon: 'audit', load: () => import('./audit/page.js') },
  { id: 'local', group: 'site', label: 'Local SEO', icon: 'pin', load: () => import('./local/page.js') },
  { id: 'search-console', group: 'site', label: 'Search Console', icon: 'google', load: () => import('./google/search-console.js') },
  { id: 'analytics', group: 'site', label: 'Analytics', icon: 'chart', load: () => import('./google/analytics.js') },
  { id: 'prompts', group: 'ai', label: 'Prompt tracking', icon: 'sparkle', load: () => import('./ai/tracking.js') },
  { id: 'prompt-research', group: 'ai', label: 'Prompt research', icon: 'search', load: () => import('./ai/research.js') },
  { id: 'prompt-explorer', group: 'ai', label: 'Prompt explorer', icon: 'chat', load: () => import('./ai/explorer.js') },
  { id: 'brand', group: 'ai', label: 'Brand mentions', icon: 'star', load: () => import('./ai/brand.js') },
  { id: 'reports', group: 'project', label: 'Reports', icon: 'report', load: () => import('./reports/page.js') },
  { id: 'context', group: 'project', label: 'Context', icon: 'book', load: () => import('./context/page.js') },
  { id: 'project-settings', group: 'project', label: 'Project settings', icon: 'gear', load: () => import('./projects/settings.js') },
]

/** Pages outside a project: the project list, the pack's settings, the companion guide. */
export const GLOBAL_PAGES = {
  projects: { label: 'Projects', icon: 'home', load: () => import('./projects/page.js') },
  settings: { label: 'Settings', icon: 'gear', load: () => import('./settings/page.js') },
  companion: { label: 'Use with your companion', icon: 'chat', load: () => import('./settings/companion.js') },
}
