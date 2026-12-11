/* Copyright (c) 2026 The Atelier Authors. All rights reserved.
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/. */

// The setup conversation (ON-18): the companion gets to know you one question
// at a time, following up on what you say. Answering is mostly tapping: big
// suggestion chips with an emoji, several at once when several apply (your
// apps, what you want help with), then Done; a small row underneath takes
// your own words, typed or spoken. Your last answer stays as a chat bubble
// under the question, and dots show how far along it is. "That's enough"
// ends it whenever you like; a turn that fails ends it too, with what was
// said so far. Then main turns it into your profile and the workspace it asks
// for, which the next step shows before setting anything. It runs on the
// engine you just connected; without one setup shows the question cards.
import { useEffect, useId, useRef, useState, type ReactElement } from 'react'
import { ArrowUp, Check, Mic, Square } from 'lucide-react'
import { INTERVIEW_LIMITS, INTERVIEW_MAX_QUESTIONS, type InterviewLine, type InterviewTurn } from '@shared/userProfile'
import { call, errorText } from '../../api'
import { DictationBar } from '../../chat/dictation/DictationBar'
import { heldMessage } from '../../chat/dictation/logic'
import { useDictation } from '../../chat/dictation/useDictation'
import { TipsCarousel } from '../../guidance/TipsCarousel'
import { Button, IconButton, Spinner, cx, useLatest } from '../../ui'
import { BackButton, type StepProps } from './WelcomeFlow'
import { StepFrame, StepScene } from './StepFrame'
import { useT } from '../../i18n/useT'
import { isWindows } from '../../system/platform'

interface InterviewProps extends StepProps {
  /** The companion's opening line, already fetched (it decided this step is a conversation). */
  first: InterviewTurn
}

export function InterviewStep({ first, next, back, say }: InterviewProps): ReactElement {
  const t = useT()
  const inputId = useId()
  const [lines, setLines] = useState<InterviewLine[]>([{ from: 'companion', text: first.say }])
  const [turn, setTurn] = useState<InterviewTurn>(first)
  const [picked, setPicked] = useState<string[]>([])
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<'asking' | 'thinking' | 'finishing'>('asking')
  const [error, setError] = useState<string | null>(null)
  // Spoken words land in the answer field (one line: it's an input), tidied like any dictation (MV-15).
  const dictation = useDictation((words) => setText((v) => (v ? `${v} ${words}` : words)), { singleLine: true })
  const listening = dictation.state === 'listening'
  const preparing = dictation.state === 'starting' || dictation.state === 'transcribing'
  const held = heldMessage(dictation.heldBy, t)
  const typed = useLatest(text)
  const current = useLatest(phase)
  /** An answer is on its way (it may wait for the last dictated words); a second one waits its turn. */
  const answering = useRef(false)
  /** "That's enough" while an answer was on its way: that answer goes, then the chat ends instead of asking again. */
  const enoughAfter = useRef(false)
  /** The chat is ending: finishInterview runs once. */
  const finishing = useRef(false)
  const asked = lines.filter((l) => l.from === 'companion').length
  const lastAnswer = [...lines].reverse().find((l) => l.from === 'you')?.text ?? null

  useEffect(() => say(phase === 'thinking' ? t('firstRun.interview.thinking') : turn.say), [turn, phase])

  /** Ends the chat: your profile and its workspace plan, then the review step. */
  const finish = async (all: InterviewLine[]): Promise<void> => {
    if (finishing.current) return
    finishing.current = true
    setPhase('finishing')
    setError(null)
    try {
      await call('onboarding', 'finishInterview', all.slice(-INTERVIEW_LIMITS.lines))
      next()
    } catch (err) {
      setError(errorText(err))
      finishing.current = false
      enoughAfter.current = false
      setPhase('asking')
    }
  }

  /**
   * Sends one answer: the chips in `lead`, then what's in the field. Words
   * still being dictated join it instead of being lost (a tap on a chip
   * while you speak keeps them too); a mic still starting is called off.
   */
  const answer = async (lead: string[]): Promise<void> => {
    if (current.current !== 'asking' || answering.current) return
    answering.current = true
    try {
      if (dictation.state === 'starting') dictation.cancel()
      const spoken = dictation.state === 'listening' || dictation.state === 'transcribing' ? await dictation.take() : null
      if (current.current !== 'asking' || finishing.current) return
      const own = [typed.current.trim(), spoken?.trim() ?? ''].filter(Boolean).join(' ')
      const words = [...lead, own].filter(Boolean).join(', ').trim().slice(0, INTERVIEW_LIMITS.text)
      // Nothing typed, picked or heard: nothing to send (the bar says when nothing was heard), unless it was enough.
      if (!words) {
        if (enoughAfter.current) void finish(lines)
        return
      }
      // A dictation note (nothing heard, say) was about this answer; it doesn't carry over to the next question.
      dictation.dismissError()
      const sofar: InterviewLine[] = [...lines, { from: 'you', text: words }]
      setLines(sofar)
      setText('')
      setPicked([])
      // That's enough came while the words were on their way: they go with the rest, and nothing more is asked.
      if (enoughAfter.current) return void finish(sofar)
      setPhase('thinking')
      const nextTurn = await call('onboarding', 'interviewTurn', sofar.slice(-INTERVIEW_LIMITS.lines)).catch(() => null)
      // No engine any more, or a failed turn: what you said so far is enough to go on with.
      if (!nextTurn) return void finish(sofar)
      const withReply: InterviewLine[] = [...sofar, { from: 'companion', text: nextTurn.say }]
      setLines(withReply)
      setTurn(nextTurn)
      if (nextTurn.done || enoughAfter.current) return void finish(withReply)
      setPhase('asking')
    } finally {
      answering.current = false
    }
  }

  // Several picks (and anything typed or said) go as one answer.
  const sendPicks = (): void => void answer(picked)
  const send = (): void => (turn.multi ? sendPicks() : void answer([]))
  const tap = (chip: string): void => {
    if (!turn.multi) return void answer([chip])
    setPicked((p) => (p.includes(chip) ? p.filter((c) => c !== chip) : [...p, chip]))
  }
  // "That's enough" ends it with what was said; a dictation still running is let go. An answer on its way goes first.
  const enough = (): void => {
    if (answering.current) {
      enoughAfter.current = true
      return
    }
    dictation.cancel()
    void finish(lines)
  }

  const progress = (
    <span className="iv-dots" role="img" aria-label={t('firstRun.interview.progress', { count: asked })}>
      {Array.from({ length: INTERVIEW_MAX_QUESTIONS }, (_, i) => (
        <i key={i} data-on={i < asked || undefined} />
      ))}
    </span>
  )

  if (phase === 'finishing') {
    return (
      <>
        <StepScene tiles={[]} />
        <StepFrame title={turn.done ? turn.say : t('firstRun.interview.thanks')} busy actions={null}>
          <div className="wlx__thinking" role="status">
            <span className="wlx__dots-think" aria-hidden="true"><i /><i /><i /></span>
            {t('firstRun.interview.finishing')}
            <TipsCarousel />
          </div>
        </StepFrame>
      </>
    )
  }

  return (
    <>
      <StepScene tiles={[]} />
      <StepFrame
        eyebrow={progress}
        title={turn.say}
        titleClassName="wlx__question"
        cardClassName="wlx__card iv"
        busy={phase === 'thinking'}
        back={<BackButton onBack={back} />}
        actions={
          <>
            <Button variant="ghost" disabled={phase !== 'asking'} onClick={enough}>
              {asked > 1 ? t('firstRun.interview.enough') : t('firstRun.interview.skip')}
            </Button>
            {turn.multi && (
              <Button variant="primary" icon={<Check />} disabled={phase !== 'asking' || (picked.length === 0 && !text.trim() && !listening)} onClick={sendPicks}>
                {picked.length > 0 ? t('firstRun.interview.doneCount', { count: picked.length }) : t('firstRun.interview.done')}
              </Button>
            )}
          </>
        }
      >
        {lastAnswer && (
          <p className="iv-you" aria-label={t('firstRun.interview.yourLastAnswer')}>
            <span>{lastAnswer}</span>
          </p>
        )}
        {phase === 'thinking' ? (
          <div className="wlx__thinking" role="status">
            <span className="wlx__dots-think" aria-hidden="true"><i /><i /><i /></span>
            <span className="ui-sr-only">{t('firstRun.interview.thinking')}</span>
            <TipsCarousel />
          </div>
        ) : (
          <>
            {turn.chips.length > 0 && (
              <div className="iv-chips" role="group" aria-label={t('firstRun.interview.quickReplies')}>
                {turn.chips.map((chip) => {
                  const on = picked.includes(chip)
                  return (
                    <button key={chip} type="button" className="iv-chip" aria-pressed={turn.multi ? on : undefined} onClick={() => tap(chip)}>
                      {chip}
                      {on && <Check aria-hidden />}
                    </button>
                  )
                })}
              </div>
            )}
            <div className="iv-own">
              <label className="ui-sr-only" htmlFor={inputId}>{t('firstRun.interview.yourAnswer')}</label>
              <input
                id={inputId}
                className="iv-own__input"
                value={text}
                autoFocus={turn.chips.length === 0}
                placeholder={turn.chips.length > 0 ? t('firstRun.interview.orType') : t('firstRun.interview.placeholder')}
                maxLength={INTERVIEW_LIMITS.text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  // One answer per press (a held Enter repeats); none while a typed character is still being composed.
                  if (e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing) send()
                }}
              />
              {dictation.available && (
                <IconButton
                  size="sm"
                  variant="ghost"
                  label={listening ? t('firstRun.welcomeQuestions.stop') : t('firstRun.welcomeQuestions.speak')}
                  {...(held && !listening ? { tooltip: held } : {})}
                  className={cx(held && !listening && 'dict-held')}
                  icon={listening ? <Square /> : preparing ? <Spinner size={12} /> : <Mic />}
                  pressed={listening}
                  disabled={preparing}
                  onClick={() => void (listening ? dictation.stop() : dictation.start())}
                />
              )}
              <IconButton size="sm" variant="subtle" label={t('firstRun.interview.send')} icon={<ArrowUp />} disabled={!text.trim() && !listening} onClick={send} />
            </div>
            {/* Getting the mic ready (with Cancel), the words as they're heard, or what went wrong with its fix. */}
            <DictationBar dictation={dictation} onStop={() => void dictation.stop()} className="dict-bar--inline" />
            {error && <p className="co-field__error" role="alert">{t('firstRun.interview.failed', { error })}</p>}
            {asked === 1 && <p className="iv-note">{t((isWindows() ? 'firstRun.interview.privacy.win' : 'firstRun.interview.privacy'))}</p>}
          </>
        )}
      </StepFrame>
    </>
  )
}
