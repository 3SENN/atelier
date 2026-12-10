import { CircleAlert, Copy, PenLine, WandSparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty } from '@/components/ui/empty'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { atelier, reportState } from '@/lib/atelier'

const APP_NAME = '%APP_NAME%'

// An AI tool: it asks for the model (permissions.model in atelier-pack.json) and writes with the
// person's own AI through atelier.ai.stream. The text goes in on the left, the answer comes out on
// the right as it's written.
const STYLES = {
  friendly: { label: 'Friendly', ask: 'warm and friendly, as if to someone you know' },
  formal: { label: 'Formal', ask: 'polite and professional' },
  shorter: { label: 'Shorter', ask: 'about half as long, keeping every fact' },
  plain: { label: 'Plain', ask: 'in plain words a twelve-year-old would follow' },
} as const

type Style = keyof typeof STYLES
type State = 'idle' | 'writing' | 'done' | 'error'

const EXAMPLE = 'Hi Tomás, following up on our call. We can deliver the new logo files by Friday 19 December if we get your feedback on the two sketches by Monday. After that the studio is closed until 5 January.'

export function App() {
  const [text, setText] = useState(EXAMPLE)
  const [style, setStyle] = useState<Style>('friendly')
  const [answer, setAnswer] = useState('')
  const [state, setState] = useState<State>('idle')
  const [error, setError] = useState('')
  const busy = useRef(false)

  useEffect(() => reportState({ state, answered: answer.length > 0 }), [state, answer.length > 0])

  const rewrite = async () => {
    if (!text.trim() || busy.current) return
    if (!atelier?.ai) {
      setError('This needs %BRAND%’s AI: open the app in %BRAND%.')
      setState('error')
      return
    }
    busy.current = true
    setAnswer('')
    setState('writing')
    try {
      await atelier.ai.stream(`Rewrite this text so it reads ${STYLES[style].ask}. Answer with the rewritten text only.\n\n${text.trim()}`, {
        tier: 'fast',
        onText: (piece) => setAnswer((a) => a + piece),
      })
      setState('done')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setState('error')
    } finally {
      busy.current = false
    }
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b px-4 md:px-6">
        <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
          <PenLine className="size-4" />
        </span>
        <span className="font-display font-semibold">{APP_NAME}</span>
      </header>
      <main className="mx-auto grid w-full max-w-6xl flex-1 items-start gap-4 p-4 md:p-8 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Your text</CardTitle>
            <CardDescription>Paste an email, a message or a paragraph.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <Label htmlFor="text" className="sr-only">
              Your text
            </Label>
            <Textarea
              id="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void rewrite()
              }}
              className="min-h-48"
            />
            <div className="flex flex-col gap-2.5">
              <span id="style-label" className="font-semibold">
                Make it
              </span>
              <RadioGroup aria-labelledby="style-label" value={style} onValueChange={(v) => setStyle(v as Style)} className="flex flex-wrap gap-x-5 gap-y-2">
                {(Object.keys(STYLES) as Style[]).map((s) => (
                  <Label key={s} className="font-medium">
                    <RadioGroupItem value={s} aria-label={STYLES[s].label} /> {STYLES[s].label}
                  </Label>
                ))}
              </RadioGroup>
            </div>
          </CardContent>
          <CardFooter className="justify-between">
            <span className="text-xs text-muted-foreground tabular-nums">{text.trim() ? `${text.trim().split(/\s+/).length} words` : 'No text yet'}</span>
            <Button variant="companion" onClick={() => void rewrite()} disabled={!text.trim() || state === 'writing'}>
              <WandSparkles /> {state === 'writing' ? 'Rewriting…' : 'Rewrite'}
            </Button>
          </CardFooter>
        </Card>
        <Card className="lg:sticky lg:top-8" aria-live="polite">
          <CardHeader>
            <CardTitle>Rewritten</CardTitle>
            <CardDescription>{state === 'writing' ? 'Writing…' : state === 'done' ? STYLES[style].label : 'With your AI, in a few seconds'}</CardDescription>
            <CardAction>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Copy"
                disabled={!answer || state === 'writing'}
                onClick={() => {
                  void navigator.clipboard.writeText(answer)
                  toast.success('Copied')
                }}
              >
                <Copy />
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            {state === 'error' ? (
              <Empty icon={CircleAlert} tone="red" title="That didn’t work" description={error} action={<Button variant="outline" onClick={() => void rewrite()}>Try again</Button>} />
            ) : answer ? (
              <p className="leading-relaxed whitespace-pre-wrap">{answer}</p>
            ) : state === 'writing' ? (
              <div className="space-y-2.5 py-1">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3.5 w-11/12" />
                <Skeleton className="h-3.5 w-2/3" />
              </div>
            ) : (
              <Empty icon={WandSparkles} tone="violet" title="Your rewrite shows here" description="Choose how it should read, then press Rewrite." className="py-10" />
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
