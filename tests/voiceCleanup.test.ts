/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest'
import { cleanDictation, distance, fitToField, keepsWords, languageOf } from '../src/main/voice/cleanup'

const clean = (text: string, ctx: Parameters<typeof cleanDictation>[1] = {}): string => cleanDictation(text, ctx).text

describe('fillers and repeats', () => {
  it('drops um and uh, and the commas that were only the pause', () => {
    expect(clean('Um, so we should, uh, meet on Friday.')).toBe('So we should meet on Friday.')
    expect(clean('I think, um, we can do it.')).toBe('I think we can do it.')
    expect(clean('That’s it, um.')).toBe('That’s it.')
    expect(clean('Ehm ik denk dat het, eh, goed is.')).toBe('Ik denk dat het goed is.')
  })

  it('keeps English er out of Dutch, where it means there', () => {
    expect(clean('Er zijn drie mensen.', { language: 'nl' })).toBe('Er zijn drie mensen.')
    expect(clean('It was, er, fine.', { language: 'en' })).toBe('It was fine.')
  })

  it('drops a little word said twice, but keeps real repeats', () => {
    expect(clean('Send it to the the team.')).toBe('Send it to the team.')
    expect(clean('Ik ik kom morgen.')).toBe('Ik kom morgen.')
    expect(clean('I know that that is true.')).toBe('I know that that is true.')
    expect(clean('Ik weet dat dat klopt.')).toBe('Ik weet dat dat klopt.')
    expect(clean('It was very very good.')).toBe('It was very very good.')
  })

  it('never empties a dictation that was only a filler', () => {
    expect(clean('Um.')).toBe('Um.')
  })
})

describe('taken-back words', () => {
  it('swaps one number or name for the next', () => {
    expect(clean('Let’s meet at three no wait four.')).toBe('Let’s meet at four.')
    expect(clean('Send it to John, I mean Mike.')).toBe('Send it to Mike.')
    expect(clean('We beginnen om drie, nee wacht, vier uur.')).toBe('We beginnen om vier uur.')
  })

  it('leaves “I mean” alone when it isn’t a correction', () => {
    expect(clean('I mean, it was fine.')).toBe('I mean, it was fine.')
    expect(clean('It is great, I mean it.')).toBe('It is great, I mean it.')
  })

  it('scratch that drops the sentence so far, or the one before', () => {
    expect(clean('Book the blue room scratch that the red room.')).toBe('The red room.')
    expect(clean('I’ll be late. Scratch that. I’ll be on time.')).toBe('I’ll be on time.')
    expect(clean('Ik kom morgen. Laat maar. Ik kom vandaag.')).toBe('Ik kom vandaag.')
  })

  it('leaves the phrases alone where they mean something else', () => {
    expect(clean('Laat maar zien wat je hebt.')).toBe('Laat maar zien wat je hebt.')
    expect(clean('Please delete that file.')).toBe('Please delete that file.')
    // Inside a sentence "delete that" is what the person wants done, not a take-back.
    expect(clean('The draft is wrong. Please delete that.')).toBe('The draft is wrong. Please delete that.')
    expect(clean('That file is old, you can delete that, it is not needed.')).toBe('That file is old, you can delete that, it is not needed.')
    expect(clean('Ik schrap dat stuk morgen.', { language: 'nl' })).toBe('Ik schrap dat stuk morgen.')
    expect(clean('I need to scratch that itch.')).toBe('I need to scratch that itch.')
  })

  it('takes a sentence back with “delete that” said as a sentence of its own', () => {
    expect(clean('Meet on Tuesday. Delete that. Meet on Wednesday.')).toBe('Meet on Wednesday.')
  })
})

describe('spoken formatting', () => {
  it('turns new line, new paragraph and bullet point into text layout', () => {
    expect(clean('Hello. New line. How are you?')).toBe('Hello.\nHow are you?')
    expect(clean('Thanks new paragraph best regards')).toBe('Thanks\n\nBest regards')
    expect(clean('Shopping bullet point milk bullet point eggs')).toBe('Shopping\n- Milk\n- Eggs')
    expect(clean('Hoi nieuwe regel tot morgen')).toBe('Hoi\nTot morgen')
  })

  it('keeps a bullet when a filler follows it', () => {
    expect(clean('bullet point um milk')).toBe('- Milk')
    expect(clean('Eggs bullet point, uh, milk bullet point bread')).toBe('Eggs\n- Milk\n- Bread')
  })

  it('leaves the words alone after a determiner', () => {
    expect(clean('Our new line of shoes is out.')).toBe('Our new line of shoes is out.')
    expect(clean('Dat is de nieuwe regel.')).toBe('Dat is de nieuwe regel.')
  })
})

describe('addresses and percentages', () => {
  it('writes a spoken address as one', () => {
    expect(clean('Mail anna at gmail dot com please.')).toBe('Mail anna@gmail.com please.')
    expect(clean('My email is jan dot devries at example dot nl.')).toBe('My email is jan.devries@example.nl.')
    expect(clean('Het adres is piet at ziggo dot nl.')).toBe('Het adres is piet@ziggo.nl.')
    expect(clean('Het adres is piet apenstaartje example punt nl.')).toBe('Het adres is piet@example.nl.')
  })

  it('leaves “look at google dot com” alone', () => {
    expect(clean('Look at google dot com.')).toBe('Look at google dot com.')
  })

  it('leaves an address with a spaced name as said, rather than half of it', () => {
    expect(clean('Mail anna dot de vries at gmail dot com.')).toBe('Mail anna dot de vries at gmail dot com.')
  })

  it('writes 50 percent as 50%', () => {
    expect(clean('Sales grew 50 percent.')).toBe('Sales grew 50%.')
    expect(clean('Dat is 20 procent meer.')).toBe('Dat is 20% meer.')
  })
})

describe('learned words and names on the page', () => {
  it('types a learned word as taught, a capital at a sentence start', () => {
    const learned = [{ from: 'cooper netties', to: 'Kubernetes' }, { from: 'figma', to: 'Figma' }, { from: 'atelier', to: 'atelier' }]
    expect(clean('Deploy it on cooper netties tonight.', { learned })).toBe('Deploy it on Kubernetes tonight.')
    expect(clean('open it in figma', { learned })).toBe('Open it in Figma')
    expect(clean('atelier is open.', { learned })).toBe('Atelier is open.')
  })

  it('spells a name as the page does when it is one letter off', () => {
    expect(clean('Thanks Nick, see you soon.', { names: ['Nik', 'Patel'] })).toBe('Thanks Nik, see you soon.')
    expect(clean('Ask Jansen about it.', { names: ['Janssen'] })).toBe('Ask Janssen about it.')
  })

  it('never takes a common word or an unclear match', () => {
    expect(clean('Mark the date.', { names: ['Marc'] })).toBe('Mark the date.')
    expect(clean('Thanks Ana.', { names: ['Anna', 'Ania'] })).toBe('Thanks Ana.')
    expect(clean('Thanks Bob.', { names: ['Rob'] })).toBe('Thanks Bob.')
  })

  it('leaves a sentence’s first word alone: its capital says nothing about a name', () => {
    const names = ['Dean', 'Bert', 'Thanh', 'Anna']
    expect(clean('Dear Anna, thanks for the update.', { names })).toBe('Dear Anna, thanks for the update.')
    expect(clean('Thanks for the update. Best regards.', { names })).toBe('Thanks for the update. Best regards.')
  })
})

describe('mid-sentence dictation', () => {
  it('adds no capital the recognizer didn’t give', () => {
    expect(clean('bananas and apples', { before: 'I like ' })).toBe('bananas and apples')
    // At a sentence start it still gets one.
    expect(clean('bananas and apples', { before: 'Done. ' })).toBe('Bananas and apples')
  })
})

describe('fitting the field', () => {
  it('adds a space and drops the capital when the field is mid-sentence', () => {
    expect(fitToField('The report is ready.', { before: 'I think', after: '', singleLine: false, noFinalStop: false })).toBe(' the report is ready.')
    expect(fitToField('Paris is nice.', { before: 'I think', after: '', singleLine: false, noFinalStop: false })).toBe(' Paris is nice.')
  })

  it('starts a sentence with a capital after a full stop or on an empty field', () => {
    expect(fitToField('see you tomorrow.', { before: 'Thanks.', after: '', singleLine: false, noFinalStop: false })).toBe(' See you tomorrow.')
    expect(fitToField('see you tomorrow.', { before: '', after: '', singleLine: false, noFinalStop: false })).toBe('See you tomorrow.')
  })

  it('drops the full stop before text that goes on, and keeps a space after', () => {
    expect(fitToField('Go home.', { before: 'I want to ', after: 'tomorrow', singleLine: false, noFinalStop: false })).toBe('go home ')
  })

  it('makes one line in an input and drops the full stop on a search line', () => {
    expect(fitToField('First\nSecond.', { before: '', after: '', singleLine: true, noFinalStop: true })).toBe('First Second')
  })

  it('puts a list item on its own line', () => {
    expect(fitToField('- Milk', { before: 'Shopping:', after: '', singleLine: false, noFinalStop: false })).toBe('\n- Milk')
  })

  it('keeps a site’s small-letter habit', () => {
    expect(cleanDictation('Sounds good.', { before: '', habits: { noFinalStop: true, lowerStart: true } }).text).toBe('sounds good')
  })

  it('changes nothing around the caret when the field is unknown', () => {
    expect(fitToField('Hello.', { before: null, after: null, singleLine: false, noFinalStop: false })).toBe('Hello.')
  })
})

describe('the guard', () => {
  it('accepts dropped words and refuses glued or invented ones', () => {
    expect(keepsWords('the the cat', 'the cat')).toBe(true)
    expect(keepsWords('I want to use', 'Iwanttouse')).toBe(false)
    expect(keepsWords('meet at three', 'meet at four')).toBe(false)
    expect(keepsWords('anna at gmail dot com', 'anna@gmail.com', (w) => w === 'anna@gmail.com')).toBe(true)
  })

  it('reports which stages changed the text, never the text', () => {
    expect(cleanDictation('Um, the the report.').stages).toEqual(['fillers', 'repeats', 'tidy'])
  })

  it('can fit the field without tidying', () => {
    expect(cleanDictation('um hello', { before: '' }, { tidy: false }).text).toBe('Um hello')
  })
})

describe('helpers', () => {
  it('reads a language from a locale', () => {
    expect(languageOf('nl-NL')).toBe('nl')
    expect(languageOf(null)).toBe('en')
  })

  it('caps edit distance', () => {
    expect(distance('nick', 'nik')).toBe(1)
    expect(distance('abcdef', 'uvwxyz', 2)).toBe(3)
  })
})
