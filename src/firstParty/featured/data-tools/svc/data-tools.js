/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// Data tools as a service the person's companion (and other packs) can call
// (docs/apps.md › Services): "turn this CSV into JSON" or "what's in this
// spreadsheet" ends here, in the pack's own code, on this computer. It runs in
// Atelier's hidden tool host page for this pack, which has no import map and
// allows no workers, so it imports the app's rules by path and does the work
// itself. Everything but reading the file and handing one back lives in
// logic.js, where the tests reach it.
import { serviceConvert, serviceDescribe, serviceFile, serviceOutputProblem, serviceQuery, serviceSizeProblem } from '/app/logic.js'

/** The file's bytes, from the read-only address Atelier gave this pack for it. */
async function readBytes(file) {
  const response = await fetch(file.url).catch(() => null)
  if (!response?.ok) throw new Error(`Couldn’t read ${file.name || 'the file'}. Send it again.`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  const problem = serviceSizeProblem(file.name, bytes.byteLength)
  if (problem) throw new Error(problem)
  return bytes
}

/**
 * convert({ file, to, pretty?, path? }): the file as CSV, TSV, JSON or JSON
 * Lines, handed back as a new file. Answers { file, name, from, to, rows,
 * columns }.
 */
export async function convert(input) {
  const file = serviceFile(input)
  const output = globalThis.atelier?.files?.output
  if (typeof output !== 'function') throw new Error('This version of Atelier can’t take files back from Data tools.')
  const made = serviceConvert(await readBytes(file), file, input)
  const bytes = new TextEncoder().encode(made.text)
  const problem = serviceOutputProblem(bytes.byteLength, made)
  if (problem) throw new Error(problem)
  return { file: await output(made.name, bytes, made.type), name: made.name, from: made.from, to: made.to, rows: made.rows, columns: made.columns }
}

/** describe({ file, sample?, path? }): its format, row count, each column's type and stats, and its first rows. */
export async function describe(input) {
  const file = serviceFile(input)
  return serviceDescribe(await readBytes(file), file, input)
}

/** query({ file, filter?, sort?, limit?, path? }): up to 200 rows that match, in the order asked. */
export async function query(input) {
  const file = serviceFile(input)
  return serviceQuery(await readBytes(file), file, input)
}
