import { zodResolver } from '@hookform/resolvers/zod'
import { ChevronRight, CircleAlert, Ellipsis, HardDrive, Plus, Search, Trash2, UserRound, Users } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'
import { AppShell } from '@/components/ui/app-shell'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty } from '@/components/ui/empty'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PageHeader } from '@/components/ui/page-header'
import { SampleNotice } from '@/components/ui/sample-notice'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { reportState } from '@/lib/atelier'
import { useStoredState } from '@/lib/storage'
import { initials, type Tone } from '@/lib/utils'

const APP_NAME = '%APP_NAME%'

type Status = 'lead' | 'active' | 'paused'

interface Client {
  id: string
  name: string
  company: string
  email: string
  status: Status
  note: string
  added: string
  /** One of the examples the app starts with, cleared with Clear samples. */
  sample?: boolean
}

const STATUS: Record<Status, { label: string; plural: string; tone: Tone }> = {
  lead: { label: 'Lead', plural: 'Leads', tone: 'gray' },
  active: { label: 'Active', plural: 'Active', tone: 'green' },
  paused: { label: 'Paused', plural: 'Paused', tone: 'amber' },
}

// Real-looking examples, so every state shows from the first look. They're marked as samples: the notice
// over the list says so, and Clear samples takes them away, leaving the person's own (or the empty state).
const SAMPLE: Client[] = [
  { id: 'c1', name: 'Lena Vogel', company: 'Vogel Bakery', email: 'lena@vogelbakery.example', status: 'active', note: 'Menu cards for the spring range', added: '2026-11-28', sample: true },
  { id: 'c2', name: 'Tomás Ruiz', company: 'Ruiz & Daughters', email: 'tomas@ruiz.example', status: 'lead', note: 'Asked for a quote on a logo refresh', added: '2026-12-08', sample: true },
  { id: 'c3', name: 'Aiko Tanaka', company: 'Studio Kumo', email: 'aiko@kumo.example', status: 'active', note: 'Website, phase two', added: '2026-10-14', sample: true },
  { id: 'c4', name: 'Sam Okafor', company: 'Northside Cycles', email: 'sam@northside.example', status: 'paused', note: 'Picks up again in February', added: '2026-09-02', sample: true },
  { id: 'c5', name: 'Elise Martin', company: 'Maison Martin', email: 'elise@maisonmartin.example', status: 'active', note: 'Packaging for the gift boxes', added: '2026-11-03', sample: true },
]

const schema = z.object({
  name: z.string().trim().min(1, 'Add a name.'),
  company: z.string().trim(),
  email: z.union([z.literal(''), z.email('That doesn’t look like an email address.')]),
  status: z.enum(['lead', 'active', 'paused']),
  note: z.string().trim().max(200, 'Keep the note under 200 characters.'),
})

type NewClient = z.infer<typeof schema>

// Dates in the person's own locale.
const day = new Intl.DateTimeFormat(navigator.language, { day: 'numeric', month: 'short' })

export function App() {
  const { value: clients, setValue: setClients, status, error, retry } = useStoredState<Client[]>('clients', SAMPLE)
  const [filter, setFilter] = useState<Status | 'all'>('all')
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return clients.filter((c) => (filter === 'all' || c.status === filter) && (!q || `${c.name} ${c.company} ${c.email}`.toLowerCase().includes(q)))
  }, [clients, filter, query])

  useEffect(() => reportState({ status, clients: clients.length, shown: shown.length, filter }), [status, clients.length, shown.length, filter])

  const count = (s: Status) => clients.filter((c) => c.status === s).length
  const add = (data: NewClient) => {
    const client: Client = { ...data, id: crypto.randomUUID(), added: new Date().toISOString().slice(0, 10) }
    setClients((all) => [client, ...all])
    setAdding(false)
    toast.success(`${client.name} added`)
  }
  const remove = (client: Client) => {
    setClients((all) => all.filter((c) => c.id !== client.id))
    toast(`${client.name} removed`, { action: { label: 'Undo', onClick: () => setClients((all) => [client, ...all]) } })
  }
  const clearSamples = () => {
    setClients((all) => all.filter((c) => !c.sample))
    toast('Sample clients cleared')
  }
  const move = (client: Client, next: Status) => setClients((all) => all.map((c) => (c.id === client.id ? { ...c, status: next } : c)))

  const title = filter === 'all' ? 'All clients' : STATUS[filter].plural
  return (
    <AppShell
      name={APP_NAME}
      logo={
        <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
          <Users className="size-4" />
        </span>
      }
      nav={[
        {
          items: [
            { label: 'All clients', icon: Users, count: clients.length, active: filter === 'all', onSelect: () => setFilter('all') },
            ...(Object.keys(STATUS) as Status[]).map((s) => ({ label: STATUS[s].plural, dot: STATUS[s].tone, count: count(s), active: filter === s, onSelect: () => setFilter(s) })),
          ],
        },
      ]}
      foot={
        <p className="flex items-center gap-2 px-2 text-xs text-muted-foreground">
          <HardDrive className="size-3.5" /> Saved on this computer
        </p>
      }
      header={
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="truncate">{APP_NAME}</span>
          <ChevronRight className="size-3.5 shrink-0" />
          <span className="truncate font-medium text-foreground">{title}</span>
        </nav>
      }
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 @3xl:p-8">
        <PageHeader
          title={title}
          description={status === 'ready' ? `${clients.length} clients, ${count('active')} active` : 'Opening your clients…'}
          actions={
            <Button onClick={() => setAdding(true)} disabled={status !== 'ready'}>
              <Plus /> Add client
            </Button>
          }
        />
        {status === 'ready' && clients.some((c) => c.sample) && <SampleNotice onClear={clearSamples}>These are sample clients, so you can see how it works. Clearing them keeps the ones you add.</SampleNotice>}
        <Card className="gap-0 py-0">
          <div className="border-b p-3">
            <label className="relative block max-w-sm">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, company or email" aria-label="Search clients" className="pl-9" />
            </label>
          </div>
          {status === 'loading' ? (
            <ul aria-label="Loading clients">
              {[0, 1, 2, 3].map((i) => (
                <li key={i} className="flex items-center gap-3 border-b px-4 py-3 last:border-0">
                  <Skeleton className="size-9 rounded-full" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-3.5 w-40" />
                    <Skeleton className="h-3 w-56" />
                  </div>
                </li>
              ))}
            </ul>
          ) : status === 'error' ? (
            <Empty icon={CircleAlert} tone="red" title="Your clients couldn’t be opened" description={error ?? 'Something went wrong while reading them.'} action={<Button variant="outline" onClick={retry}>Try again</Button>} />
          ) : clients.length === 0 ? (
            <Empty icon={UserRound} title="No clients yet" description="Add the people you work with, and what you’re doing for them." action={<Button onClick={() => setAdding(true)}><Plus /> Add client</Button>} />
          ) : shown.length === 0 ? (
            <Empty icon={Search} title={query ? `No clients match “${query}”` : `No ${title.toLowerCase()} clients`} description="Try another name, or look in all clients." action={<Button variant="outline" onClick={() => { setQuery(''); setFilter('all') }}>Show all clients</Button>} />
          ) : (
            <ul>
              {shown.map((client) => (
                <li key={client.id} className="flex items-center gap-3 border-b px-4 py-3 transition-colors duration-150 last:border-0 hover:bg-accent/60 motion-safe:animate-rise">
                  <Avatar className="size-9">
                    <AvatarFallback tone={STATUS[client.status].tone}>{initials(client.name)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{client.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{[client.company, client.note].filter(Boolean).join(' · ')}</p>
                  </div>
                  <Badge tone={STATUS[client.status].tone}>{STATUS[client.status].label}</Badge>
                  <span className="hidden w-16 text-right text-xs text-muted-foreground tabular-nums @lg:block">{day.format(new Date(client.added))}</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`More for ${client.name}`}>
                        <Ellipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuLabel>Move to</DropdownMenuLabel>
                      {(Object.keys(STATUS) as Status[])
                        .filter((s) => s !== client.status)
                        .map((s) => (
                          <DropdownMenuItem key={s} onSelect={() => move(client, s)}>
                            {STATUS[s].label}
                          </DropdownMenuItem>
                        ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => remove(client)}>
                        <Trash2 /> Remove
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <AddClient open={adding} onOpenChange={setAdding} onAdd={add} />
    </AppShell>
  )
}

function AddClient({ open, onOpenChange, onAdd }: { open: boolean; onOpenChange: (open: boolean) => void; onAdd: (client: NewClient) => void }) {
  const form = useForm<NewClient>({ resolver: zodResolver(schema), defaultValues: { name: '', company: '', email: '', status: 'lead', note: '' } })
  useEffect(() => {
    if (open) form.reset()
  }, [open, form])
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a client</DialogTitle>
          <DialogDescription>Who they are and where things stand. You can change it later.</DialogDescription>
        </DialogHeader>
        <form id="add-client" onSubmit={form.handleSubmit(onAdd)} noValidate>
          <FieldGroup>
            <Controller
              name="name"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="client-name">Name</FieldLabel>
                  <Input {...field} id="client-name" placeholder="Lena Vogel" autoComplete="off" aria-invalid={fieldState.invalid} />
                  <FieldError errors={[fieldState.error]} />
                </Field>
              )}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Controller
                name="company"
                control={form.control}
                render={({ field }) => (
                  <Field>
                    <FieldLabel htmlFor="client-company">Company</FieldLabel>
                    <Input {...field} id="client-company" placeholder="Vogel Bakery" autoComplete="off" />
                  </Field>
                )}
              />
              <Controller
                name="status"
                control={form.control}
                render={({ field }) => (
                  <Field>
                    <FieldLabel htmlFor="client-status">Status</FieldLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="client-status" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(STATUS) as Status[]).map((s) => (
                          <SelectItem key={s} value={s}>
                            {STATUS[s].label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              />
            </div>
            <Controller
              name="email"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="client-email">Email</FieldLabel>
                  <Input {...field} id="client-email" type="email" placeholder="lena@vogelbakery.example" aria-invalid={fieldState.invalid} />
                  <FieldError errors={[fieldState.error]} />
                </Field>
              )}
            />
            <Controller
              name="note"
              control={form.control}
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="client-note">Note</FieldLabel>
                  <Textarea {...field} id="client-note" placeholder="What you’re doing for them" rows={2} aria-invalid={fieldState.invalid} />
                  <FieldError errors={[fieldState.error]} />
                </Field>
              )}
            />
          </FieldGroup>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="add-client">
            Add client
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
