/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The packs service's zod contracts (docs/packs.md): what the chrome may send.
import { z } from 'zod'
import { PACK_AUTH_ACCOUNT_PATTERN, PACK_AUTH_ID_PATTERN, PACK_ENV_NAME_PATTERN, PACK_ID_PATTERN, PACK_ITEM_ID_PATTERN, PACK_SECRET_LIMITS, PACK_SHARE_IMAGE_MAX, PACK_SHARE_NOTE_MAX, isPackAssetPath, isPackPath, type PacksServices } from '@shared/packs'
import { STUDIO_RUN_PATTERN, type StudioServices } from '@shared/studio'
import { PACK_CONNECTION_ID_PATTERN, PACK_CONNECTION_KIND_PATTERN, PACK_CONNECTION_LIMITS, PACK_REACHES, type PackConnectionServices, type PackReach } from '@shared/packConnections'
import { PACK_CONTENT_ID_PATTERN, PACK_CONTENT_LIMITS, type PackContentServices } from '@shared/packContent'
import type { SchemaMap } from '../schemas/types'

const id = z.string().regex(PACK_ID_PATTERN)
const itemId = z.string().regex(PACK_ITEM_ID_PATTERN)
const token = z.string().uuid()
const https = z.string().min(8).max(2048).regex(/^https?:\/\//i)
const path = z.string().max(300).refine(isPackPath)

export const PACKS_SCHEMAS: SchemaMap<PacksServices> = {
  packs: {
    state: z.tuple([]),
    get: z.tuple([id]),
    setEnabled: z.tuple([id, z.boolean()]),
    remove: z.tuple([id]),
    openedReview: z.tuple([token]),
    reviewFile: z.tuple([]),
    reviewLink: z.tuple([https]),
    reviewDraft: z.tuple([id]),
    reviewIndexEntry: z.tuple([https, id]),
    reviewUpdate: z.tuple([id]),
    confirmInstall: z.tuple([token]),
    cancelReview: z.tuple([token]),
    exportPack: z.tuple([
      id,
      z.enum(['installed', 'draft']),
      z
        .object({
          note: z.string().max(PACK_SHARE_NOTE_MAX).optional(),
          // A PNG data URL: base64 is a third larger than the bytes.
          image: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(Math.ceil((PACK_SHARE_IMAGE_MAX * 4) / 3) + 32).optional(),
          includeContent: z.boolean().optional(),
        })
        .strict()
        .optional(),
    ]),
    appStill: z.tuple([id, itemId]),
    revokeGranted: z.tuple([id]),
    loadFolder: z.tuple([]),
    chooseAssets: z.tuple([id, itemId, itemId, z.string().max(80).regex(/^[a-z0-9][a-z0-9-]{1,31}\/[a-z0-9][a-z0-9-]{0,31}$/).nullable()]),
    reloadFolder: z.tuple([id]),
    openWorld: z.tuple([z.string().max(400).regex(/^(own:[a-z0-9][a-z0-9-]{0,47}|pack:[a-z0-9][a-z0-9-]{1,31}\/.{1,300})$/)]),
    setSecret: z.tuple([id, z.string().regex(PACK_ENV_NAME_PATTERN), z.string().max(PACK_SECRET_LIMITS.valueChars + 200)]),
    clearSecret: z.tuple([id, z.string().regex(PACK_ENV_NAME_PATTERN)]),
    signIn: z.tuple([id, z.string().regex(PACK_AUTH_ID_PATTERN)]),
    signOut: z.tuple([id, z.string().regex(PACK_AUTH_ID_PATTERN), z.string().regex(PACK_AUTH_ACCOUNT_PATTERN).optional()]),
    setAuthClient: z.tuple([id, z.string().regex(PACK_AUTH_ID_PATTERN), z.string().max(2_000).nullable(), z.string().max(2_000).nullable()]),
    revokeHost: z.tuple([id, z.string().min(1).max(260)]),
    runJob: z.tuple([id, z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/)]),
    remix: z.tuple([id, z.string().min(1).max(64).optional()]),
    startBuild: z.tuple([z.string().trim().min(1).max(10_000), z.string().min(1).max(64).optional()]),
    startAppBuild: z.tuple([z.string().trim().min(1).max(10_000), z.string().min(1).max(64).optional()]),
    editDraft: z.tuple([id, z.string().min(1).max(64).optional()]),
    removeDraft: z.tuple([id]),
    revealDraft: z.tuple([id]),
    openPanel: z.tuple([id, itemId, z.boolean().optional()]),
    openApp: z.tuple([id, itemId]),
    sidebar: z.tuple([]),
    items: z.tuple([]),
    cards: z.tuple([]),
    openCard: z.tuple([id, itemId]),
    addRoutine: z.tuple([id, itemId]),
    addCompanion: z.tuple([id, path]),
    addConnector: z.tuple([id, itemId]),
    checkUpdates: z.tuple([]),
    addIndex: z.tuple([https]),
    signInIndex: z.tuple([https]),
    removeIndex: z.tuple([z.string().min(1).max(2048)]),
    browse: z.tuple([]),
    featured: z.tuple([]),
    addFeatured: z.tuple([id]),
    reviewListed: z.tuple([id]),
    dismissMoved: z.tuple([id]),
    browseImage: z.tuple([z.string().min(8).max(2048), id]),
    findInBrowse: z.tuple([id]),
    clearLog: z.tuple([id]),
    saveLog: z.tuple([id]),
    shareAs: z.tuple([z.enum(['skill', 'tweak', 'app', 'companion']), z.string().min(1).max(128)]),
  },
}

// Asset names (spaces and the like) are allowed inside an app's folder; the store checks which folder.
const studioPath = z.string().min(1).max(400).refine((p) => isPackPath(p) || isPackAssetPath(p))
const seq = z.number().int().min(1).max(1_000_000)

/** The Studio's contracts (docs/studio.md): a draft's id, its paths, a change's number. */
export const STUDIO_SCHEMAS: SchemaMap<StudioServices> = {
  studio: {
    forChat: z.tuple([z.string().min(1).max(64)]),
    view: z.tuple([id]),
    open: z.tuple([id]),
    files: z.tuple([id]),
    readFile: z.tuple([id, studioPath]),
    // A text file up to the editing limit, with room for the characters UTF-8 makes longer.
    writeFile: z.tuple([id, studioPath, z.string().max(1024 * 1024)]),
    newFile: z.tuple([id, studioPath]),
    addFiles: z.tuple([id, z.string().max(300).refine((f) => f.replace(/^\/+|\/+$/g, '') === '' || studioPath.safeParse(`${f.replace(/^\/+|\/+$/g, '')}/x`).success)]),
    deleteFile: z.tuple([id, studioPath]),
    moveFile: z.tuple([id, studioPath, studioPath]),
    changes: z.tuple([id]),
    diff: z.tuple([id, seq]),
    goBack: z.tuple([id, seq]),
    check: z.tuple([id]),
    frames: z.tuple([id, z.string().regex(STUDIO_RUN_PATTERN)]),
    still: z.tuple([id]),
    importFolder: z.tuple([]),
  },
}

/** Connections' contracts (docs/studio.md › Connections): a pack, one of its connections, an address or a pack's server, a reach. */
export const CONNECTION_SCHEMAS: SchemaMap<PackConnectionServices> = {
  packConnections: {
    view: z.tuple([id, z.boolean()]),
    set: z.tuple([
      id,
      z.boolean(),
      z.string().regex(PACK_CONNECTION_ID_PATTERN),
      z.union([z.object({ url: z.string().min(1).max(PACK_CONNECTION_LIMITS.urlChars) }).strict(), z.object({ pack: id }).strict()]).nullable(),
    ]),
    setReach: z.tuple([id, z.boolean(), z.enum(PACK_REACHES as [PackReach, ...PackReach[]])]),
    test: z.tuple([z.string().min(1).max(PACK_CONNECTION_LIMITS.urlChars)]),
    servers: z.tuple([z.string().regex(PACK_CONNECTION_KIND_PATTERN).nullable()]),
    closed: z.tuple([id]),
  },
}

const appId = z.string().regex(PACK_ITEM_ID_PATTERN)
const fieldId = z.string().regex(PACK_CONTENT_ID_PATTERN)
const contentValue = z.union([z.string().max(PACK_CONTENT_LIMITS.longTextChars), z.number().finite(), z.boolean(), z.array(z.string().max(PACK_CONTENT_LIMITS.itemChars)).max(PACK_CONTENT_LIMITS.listItems)])
const editMode = z.enum(['off', 'edit', 'note'])

/** Edit mode's contracts (docs/studio.md › Edit mode and notes): a pack (installed or its draft), one of its apps' fields, a value, a tab. */
export const CONTENT_SCHEMAS: SchemaMap<PackContentServices> = {
  packContent: {
    view: z.tuple([id, z.boolean()]),
    set: z.tuple([id, z.boolean(), appId, fieldId, contentValue]),
    reset: z.tuple([id, z.boolean(), appId, fieldId.nullable()]),
    pickImage: z.tuple([id, z.boolean(), appId, fieldId]),
    setMode: z.tuple([z.string().max(64).nullable(), editMode]),
    edit: z.tuple([id, z.boolean(), z.enum(['edit', 'note'])]),
    notes: z.tuple([id]),
    removeNote: z.tuple([id, z.number().int().min(1).max(100_000)]),
    sendNotes: z.tuple([id]),
    clearNotes: z.tuple([id]),
    openSheet: z.tuple([id, z.boolean(), appId, fieldId.nullable()]),
  },
}
