import { ArrowLeft, CheckCheck, ChevronRight, Clock, Inbox, Send } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { AppShell } from '@/components/ui/app-shell'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty } from '@/components/ui/empty'
import { Label } from '@/components/ui/label'
import { SampleNotice } from '@/components/ui/sample-notice'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { useIsMobile } from '@/hooks/use-mobile'
import { reportState } from '@/lib/atelier'
import { useStoredState } from '@/lib/storage'
import { cn, initials, type Tone } from '@/lib/utils'
import { type Request, type RequestStatus, REQUESTS, type Topic } from './data'

const APP_NAME = '%APP_NAME%'

const STATUS: Record<RequestStatus, { label: string; icon: typeof Inbox }> = {
  open: { label: 'Open', icon: Inbox },
  waiting: { label: 'Waiting on them', icon: Clock },
  done: { label: 'Done', icon: CheckCheck },
}

const TOPIC: Record<Topic, { label: string; tone: Tone }> = {
  billing: { label: 'Billing', tone: 'violet' },
  order: { label: 'Order', tone: 'teal' },
  question: { label: 'Question', tone: 'blue' },
}

// Times and dates in the person's own locale.
const time = new Intl.DateTimeFormat(navigator.language, { hour: '2-digit', minute: '2-digit' })
const date = new Intl.DateTimeFormat(navigator.language, { day: 'numeric', month: 'short' })
const when = (at: string) => (at.startsWith('2026-12-10') ? time.format(new Date(at)) : date.format(new Date(at)))

export function App() {
  const { value: requests, setValue: setRequests, status: loading } = useStoredState<Request[]>('requests', REQUESTS)
  const [view, setView] = useState<RequestStatus>('open')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const mobile = useIsMobile()

  const shown = requests.filter((r) => r.status === view)
  // On a wide window the first request is open beside the list; on a phone the list comes first.
  const selected = requests.find((r) => r.id === selectedId) ?? (mobile ? null : (shown[0] ?? null))

  useEffect(() => reportState({ status: loading, view, shown: shown.length, selected: selected?.id ?? null }), [loading, view, shown.length, selected?.id])

  const update = (id: string, change: Partial<Request>) => setRequests((all) => all.map((r) => (r.id === id ? { ...r, ...change } : r)))
  const clearSamples = () => {
    setRequests((all) => all.filter((r) => !r.sample))
    setSelectedId(null)
    toast('Sample requests cleared')
  }
  const reply = (request: Request, text: string) => {
    update(request.id, { status: 'waiting', messages: [...request.messages, { from: 'me', text, at: new Date().toISOString().slice(0, 16) }] })
    toast.success(`Reply sent to ${request.name}`)
  }

  return (
    <AppShell
      name={APP_NAME}
      logo={
        <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
          <Inbox className="size-4" />
        </span>
      }
      nav={[
        {
          items: (Object.keys(STATUS) as RequestStatus[]).map((s) => ({
            label: STATUS[s].label,
            icon: STATUS[s].icon,
            count: requests.filter((r) => r.status === s).length || undefined,
            active: view === s,
            onSelect: () => {
              setView(s)
              setSelectedId(null)
            },
          })),
        },
        { label: 'Topics', items: (Object.keys(TOPIC) as Topic[]).map((t) => ({ label: TOPIC[t].label, dot: TOPIC[t].tone, count: requests.filter((r) => r.topic === t && r.status !== 'done').length })) },
      ]}
      header={
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="truncate">{APP_NAME}</span>
          <ChevronRight className="size-3.5 shrink-0" />
          <span className="truncate font-medium text-foreground">{STATUS[view].label}</span>
        </nav>
      }
    >
      <div className="grid h-[calc(100dvh-3.5rem)] md:grid-cols-[20rem_minmax(0,1fr)] lg:grid-cols-[24rem_minmax(0,1fr)]">
        <section aria-label="Requests" className={cn('min-h-0 overflow-y-auto border-r', mobile && selected && 'hidden')}>
          {loading === 'loading' ? (
            <div className="space-y-4 p-4">
              {[0, 1, 2].map((i) => (
                <div key={i} className="space-y-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-3 w-full" />
                </div>
              ))}
            </div>
          ) : requests.length === 0 ? (
            <Empty icon={Inbox} title="No requests yet" description="Requests people send you show up here, newest first." />
          ) : shown.length === 0 ? (
            <Empty icon={CheckCheck} tone="green" title="Nothing here" description={view === 'open' ? 'Every request has an answer.' : 'Requests you move here show up in this list.'} />
          ) : (
            <ul className="flex flex-col gap-0.5 p-2">
              {requests.some((r) => r.sample) && (
                <li className="pb-1">
                  <SampleNotice onClear={clearSamples}>These are sample requests, so you can see how it works.</SampleNotice>
                </li>
              )}
              {shown.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => setSelectedId(r.id)} data-selected={selected?.id === r.id} className="flex w-full flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 hover:bg-accent data-[selected=true]:bg-companion-soft">
                    <span className="flex w-full items-center gap-2">
                      <span className="truncate font-semibold">{r.name}</span>
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">{when(r.at)}</span>
                    </span>
                    <span className="truncate">{r.subject}</span>
                    <span className="flex w-full items-center gap-2">
                      <span className="line-clamp-1 flex-1 text-xs text-muted-foreground">{r.messages[r.messages.length - 1]?.text}</span>
                      <Badge tone={TOPIC[r.topic].tone}>{TOPIC[r.topic].label}</Badge>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-label="Request" className={cn('@container min-h-0 overflow-y-auto', mobile && !selected && 'hidden')}>
          {selected ? <Detail key={selected.id} request={selected} onBack={mobile ? () => setSelectedId(null) : undefined} onStatus={(s) => update(selected.id, { status: s })} onReply={(text) => reply(selected, text)} /> : <Empty icon={Inbox} title="Choose a request" description="Pick one from the list to read it and reply." className="h-full justify-center" />}
        </section>
      </div>
    </AppShell>
  )
}

function Detail({ request, onBack, onStatus, onReply }: { request: Request; onBack?: () => void; onStatus: (status: RequestStatus) => void; onReply: (text: string) => void }) {
  const [text, setText] = useState('')
  return (
    <article className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 @2xl:p-8 motion-safe:animate-rise">
      {onBack && (
        <Button variant="ghost" size="sm" className="-ml-2 self-start" onClick={onBack}>
          <ArrowLeft /> All requests
        </Button>
      )}
      {/* The pane is an @container: its header goes side by side when the pane has room, whatever the window. */}
      <header className="flex flex-col gap-3 @md:flex-row @md:items-start @md:gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-xl leading-snug font-semibold tracking-tight">{request.subject}</h1>
          <div className="mt-2 flex min-w-0 items-center gap-2 text-muted-foreground">
            <Avatar className="size-6">
              <AvatarFallback tone={TOPIC[request.topic].tone}>{initials(request.name)}</AvatarFallback>
            </Avatar>
            <span className="shrink-0 font-medium text-foreground">{request.name}</span>
            <span className="min-w-0 truncate text-xs">{request.email}</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Label htmlFor="request-status" className="sr-only">
            Status
          </Label>
          <Select value={request.status} onValueChange={(v) => onStatus(v as RequestStatus)}>
            <SelectTrigger id="request-status" size="sm" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(STATUS) as RequestStatus[]).map((s) => (
                <SelectItem key={s} value={s}>
                  {STATUS[s].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </header>
      <ol className="flex flex-col gap-3">
        {request.messages.map((m, i) => (
          <li key={i} className={cn('max-w-[85%] rounded-xl px-4 py-3 leading-relaxed', m.from === 'me' ? 'self-end bg-muted' : 'self-start bg-card shadow-xs ring-1 ring-border')}>
            <p>{m.text}</p>
            <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">
              {m.from === 'me' ? 'You' : request.name.split(' ')[0]} · {when(m.at)}
            </p>
          </li>
        ))}
      </ol>
      <form
        className="flex flex-col gap-3 rounded-xl bg-card p-3 shadow-xs ring-1 ring-border transition-shadow focus-within:ring-2 focus-within:ring-ring/50"
        onSubmit={(e) => {
          e.preventDefault()
          if (!text.trim()) return
          onReply(text.trim())
          setText('')
        }}
      >
        <Label htmlFor="reply" className="sr-only">
          Reply
        </Label>
        <Textarea id="reply" value={text} onChange={(e) => setText(e.target.value)} placeholder={`Reply to ${request.name.split(' ')[0]}…`} className="min-h-24 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0" />
        <div className="flex items-center justify-end gap-2">
          {request.status !== 'done' && (
            <Button type="button" variant="ghost" onClick={() => onStatus('done')}>
              <CheckCheck /> Mark as done
            </Button>
          )}
          <Button type="submit" disabled={!text.trim()}>
            <Send /> Send reply
          </Button>
        </div>
      </form>
    </article>
  )
}
