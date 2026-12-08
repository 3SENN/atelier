/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { MAX_LAUNCH_TARGETS, coldStartWindow, fileUrl, firstLaunchEvents, linkWindow, parseLaunchArgs } from '../src/main/system/secondInstance'

// The second-instance argv parsing: URLs, web files,
// companion files, quoted paths, and flags ignored.

describe('parseLaunchArgs', () => {
  const posix = { cwd: '/home/me', platform: 'linux' as const }
  const windows = { cwd: 'C:\\Users\\me', platform: 'win32' as const }

  it('takes http(s) and file URLs, and ignores other schemes', () => {
    const out = parseLaunchArgs(['/opt/Atelier/atelier', 'https://example.com/a?b=1', 'http://x.test', 'file:///home/me/a.html', 'javascript:alert(1)', 'mailto:a@b.c', 'ftp://x.test/f'], posix)
    expect(out.urls).toEqual(['https://example.com/a?b=1', 'http://x.test/', 'file:///home/me/a.html'])
    expect(out.companionFiles).toEqual([])
  })

  it('ignores the executable, flags and the dev app folder', () => {
    const out = parseLaunchArgs(['electron', '.', '--allow-file-access-from-files', '--original-process-start-time=1', '-psn_0_1', '--', 'https://a.test'], posix)
    expect(out).toEqual({ urls: ['https://a.test/'], companionFiles: [], background: false })
  })

  it('notes a login launch', () => {
    expect(parseLaunchArgs(['atelier', '--background'], posix)).toEqual({ urls: [], companionFiles: [], background: true })
  })

  it('takes the app a pinned app window relaunches (WA-02), once, and refuses anything that isn’t an app id', () => {
    const out = parseLaunchArgs(['Atelier.exe', '--atelier-web-app=3f2a9c1e-77b0-4c55-9d1a-0c6f1b2e4d10', '--atelier-web-app=3f2a9c1e-77b0-4c55-9d1a-0c6f1b2e4d10', '--atelier-web-app=../../x', '--atelier-web-app='], windows)
    expect(out).toEqual({ urls: [], companionFiles: [], background: false, webApps: ['3f2a9c1e-77b0-4c55-9d1a-0c6f1b2e4d10'] })
  })

  it('takes the window the taskbar’s jump list asks for, and private wins over normal (SH-32c)', () => {
    expect(parseLaunchArgs(['C:\\Atelier\\Atelier.exe', '--atelier-new-window'], windows)).toEqual({ urls: [], companionFiles: [], background: false, window: 'normal' })
    expect(parseLaunchArgs(['C:\\Atelier\\Atelier.exe', '"--atelier-new-private-window"'], windows).window).toBe('private')
    expect(parseLaunchArgs(['atelier', '--atelier-new-private-window', '--atelier-new-window'], posix).window).toBe('private')
    expect(parseLaunchArgs(['atelier', '--atelier-new-window', '--atelier-new-private-window'], posix).window).toBe('private')
    expect(parseLaunchArgs(['atelier', '--new-private-window', 'https://a.test'], posix)).toEqual({ urls: ['https://a.test/'], companionFiles: [], background: false })
  })

  it('opens web files as file URLs and sends .ateliercompanion files to the import review', () => {
    const out = parseLaunchArgs(['atelier', 'page.html', '/tmp/Pip.ATELIERCOMPANION', 'notes.txt', 'Downloads/pic.svg'], posix)
    expect(out.urls).toEqual(['file:///home/me/page.html', 'file:///home/me/Downloads/pic.svg'])
    expect(out.companionFiles).toEqual(['/tmp/Pip.ATELIERCOMPANION'])
  })

  it('handles quoted Windows paths, relative ones and spaces', () => {
    const out = parseLaunchArgs(['C:\\Program Files\\Atelier\\Atelier.exe', '"C:\\Users\\me\\My Pages\\a b.html"', 'docs\\c.htm', '"D:\\Pip.ateliercompanion"'], windows)
    expect(out.urls).toEqual(['file:///C:/Users/me/My%20Pages/a%20b.html', 'file:///C:/Users/me/docs/c.htm'])
    expect(out.companionFiles).toEqual(['D:\\Pip.ateliercompanion'])
  })

  it('skips paths that are not files when it can check', () => {
    const out = parseLaunchArgs(['atelier', 'here.html', 'gone.html'], { ...posix, isFile: (p) => p.endsWith('here.html') })
    expect(out.urls).toEqual(['file:///home/me/here.html'])
  })

  it('stops after a sane number of targets', () => {
    const many = Array.from({ length: 50 }, (_, i) => `https://a.test/${i}`)
    expect(parseLaunchArgs(['atelier', ...many], posix).urls).toHaveLength(MAX_LAUNCH_TARGETS)
  })
})

describe('fileUrl', () => {
  it('encodes per platform, including UNC shares', () => {
    expect(fileUrl('/home/me/a #1.html', 'linux')).toBe('file:///home/me/a%20%231.html')
    expect(fileUrl('C:\\a\\b.html', 'win32')).toBe('file:///C:/a/b.html')
    expect(fileUrl('\\\\server\\share\\p.html', 'win32')).toBe('file://server/share/p.html')
  })
})

describe('where opened links go', () => {
  const normal = { id: 1, kind: 'normal' }
  const other = { id: 2, kind: 'normal' }
  const priv = { id: 3, kind: 'private' }
  const chat = { id: 4, kind: 'chat' }

  it('uses the front window when it is a normal one', () => {
    expect(linkWindow(other, [normal, other])).toBe(other)
  })

  it('never uses a private or chat window, falling back to the first normal one', () => {
    expect(linkWindow(priv, [priv, normal, other])).toBe(normal)
    expect(linkWindow(chat, [chat, other])).toBe(other)
    expect(linkWindow(null, [priv, other])).toBe(other)
  })

  it('never uses an app’s own window (WA-02)', () => {
    expect(linkWindow({ id: 5, kind: 'app' }, [{ id: 5, kind: 'app' }, other])).toBe(other)
  })

  it('has none when only private or chat windows are open', () => {
    expect(linkWindow(priv, [priv, chat])).toBeNull()
    expect(linkWindow(null, [])).toBeNull()
  })
})

describe('a Windows or Linux cold start', () => {
  it('turns its links into open-url and its companion files into open-file, in order', () => {
    const targets = parseLaunchArgs(['C:\\Atelier\\Atelier.exe', '--background', 'https://example.com/', 'C:\\me\\Ada.ateliercompanion'], { cwd: 'C:\\me', platform: 'win32', isFile: () => true })
    expect(firstLaunchEvents(targets)).toEqual([
      { event: 'open-url', value: 'https://example.com/' },
      { event: 'open-file', value: 'C:\\me\\Ada.ateliercompanion' },
    ])
  })

  it('opens a private window after start-up only when the jump list asked for one (SH-32c)', () => {
    expect(coldStartWindow(['C:\\Atelier\\Atelier.exe', '--atelier-new-private-window'])).toBe('private')
    expect(coldStartWindow(['C:\\Atelier\\Atelier.exe', '--atelier-new-window'])).toBeNull()
    expect(coldStartWindow(['C:\\Atelier\\Atelier.exe'])).toBeNull()
    // argv[0] is the executable, whatever its name.
    expect(coldStartWindow(['--atelier-new-private-window'])).toBeNull()
  })

  it('has nothing to send for a plain start', () => {
    expect(firstLaunchEvents(parseLaunchArgs(['/opt/Atelier/atelier', '--no-sandbox'], { cwd: '/home/me', platform: 'linux' }))).toEqual([])
  })
})
