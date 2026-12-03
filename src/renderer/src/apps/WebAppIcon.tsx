/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// A website saved as an app (WA-01): the site's own icon, else its initial
// (also when the image won't load). Workspace › Apps and the app's own
// window (WA-02) draw it; the frame around it is theirs.
import { useState, type ReactElement } from 'react'

export function WebAppIcon({ name, icon }: { name: string; icon: string | null }): ReactElement {
  const [broken, setBroken] = useState(false)
  return icon && !broken ? <img src={icon} alt="" draggable={false} onError={() => setBroken(true)} /> : <span className="al-initial">{name.slice(0, 1).toUpperCase()}</span>
}
