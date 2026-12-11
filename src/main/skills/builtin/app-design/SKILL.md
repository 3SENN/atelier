---
name: app-design
description: Build an app that looks clean, clear and professional in {brand}: the brief, the two modes, layouts by kind, every state, and React and Tailwind code to start from ({brand} UI for kit and single-file apps).
version: 4
---

Use this when you build or change an app: a pack app (React or kit) or a quick one with build_app. {brand} gives every app one design system in two forms. React apps get it as Tailwind theme names (`atelier-kit/tailwind.css`: `bg-background`, `text-muted-foreground`, `bg-primary`); kit apps and build_app apps get {brand} UI, its CSS tokens and `ax-*` components. Both read the same tokens, so an app follows light and dark, the companion's colour and its own brand colour without writing a colour out.

## Write the brief first

For anything bigger than a one-screen tool, write `design.md` in the pack before you build (the starters carry one to rewrite). Keep it short and concrete:

```md
# Design: Harbour desk
- Audience and job: the front desk of a small marina. One job: book a berth for a visiting boat in under a minute.
- Centrepiece: the berth plan, a map of the pontoons with each berth free, booked or arriving today.
- Mode: own product (guests see the confirmation). Comfortable density.
- Brand: deep teal #0f766e in light, a calmer #5fb3a9 in dark; white text on it in light, deep teal in dark. Fonts: Fraunces for titles, Inter for the rest.
- Layout: the app starter's shell with a page per section. Today's arrivals as list-detail beside the berth plan; booking as a wizard with a summary beside the steps.
- Screens and states: Arrivals (loading rows, "No boats due today" with Add booking, a failed load with Try again), Book (errors next to each field), Done (the confirmation, with Print).
- Statuses and tags: confirmed green, waiting amber, cancelled gray; boat types as tags in blue, violet and teal.
- Sample data: 12 boats with believable names, 6 to 18 m long, two to five nights, prices in euros, arrivals this week; marked as samples, with Clear samples.
```

Then tell the person the direction in two sentences ("A calm teal front-desk app with a sidebar: arrivals on the left, the berth plan beside them. Booking is three short steps with the price beside them.") and build.

The centrepiece is the one view unique to this app: a timeline, a board, a preview, a calendar, a map. Give it the most room. A stat row over a table is every app; the centrepiece is why this one exists.

## Pick a mode

- **A tool for the person** (their own tracker, a calculator, a helper for one task): it feels like part of {brand}. Leave `--brand` unset, so the primary colour is ink. Inter, the compact density, and the companion's colour (`companion`, `--accent`) only for what is selected and for the companion's own actions.
- **Their own product** (for clients, a business, the public): one brand colour on the primary action, the active nav item and progress (the brand block below, so checkboxes, switches and progress follow it too); a display font for titles (`--font-display`) and a body font for the rest (`--font-body`, Inter unless you set it); `<html data-density="comfortable">` for bigger type and controls. Pairs that work: Fraunces over Inter (warm, editorial), Space Grotesk over Inter (technical), Plus Jakarta Sans or Manrope for both (friendly), Source Serif 4 for long reading. Every kit font has the weights from 400 to 700 except Instrument Serif, which has one (400): use it only for titles set in `font-normal`, never with `font-semibold`.
- **Comfortable density** changes exactly this: Tailwind's `text-xs` to `text-4xl` each 1 px larger, its spacing scale (`p-`, `m-`, `gap-`, `w-`, `h-`, `size-`) 10% larger, controls 36 px high instead of 32, `--card-padding` 20 px, and {brand} UI's own type scale a step up.

## What good looks like

- **Surfaces.** Warm neutrals carry most of the screen: the page is `bg-background`; a group that belongs together is a `Card` (14 px radius, a hairline ring, `shadow-xs`). Radii stay between 12 and 16 px for cards and panels, 9 px for controls. Shadows are soft: `shadow-xs` on cards, `shadow-md` on menus and popovers, the larger one only on dialogs.
- **Space.** More between groups than inside them: `gap-6` between groups, `gap-2` to `gap-3` inside, the card's own padding inside a card. Content in a shell sits in `max-w-6xl` with `p-4 @3xl:p-8`.
- **Type.** The page title `text-2xl font-semibold tracking-tight` in `font-display` (`PageHeader` sets it); a section title `text-base font-semibold`; body `text-sm`; meta `text-xs text-muted-foreground`. Labels are short and in sentence case, stat labels too. An uppercase eyebrow (`text-xs font-semibold uppercase tracking-wide text-muted-foreground`) only over a page title or a section, sparingly (`PageHeader`'s `eyebrow`), never on every tile. Nothing under 12 px.
- **Figures.** Stat tiles (`StatCard`) for the three or four numbers that matter, `tabular-nums` on every figure that changes or lines up, right-aligned in tables, formatted with `Intl` in the person's locale (`navigator.language`).
- **Icons.** lucide, 16 px (`size-4`) in buttons, rows and fields, 20 px (`size-5`) in tiles and empty states, in the text's colour. In a tinted tile: `grid size-9 place-items-center rounded-lg bg-primary-soft text-primary`.
- **Buttons.** One primary (the default `Button`) per view, named for what it does. The rest are `variant="outline"`, `"secondary"` or `"ghost"`; `"destructive"` only confirms a destructive step.
- **Motion.** Entrances take 300 ms with a 6 px rise (`motion-safe:animate-rise`, or motion's `initial={{ opacity: 0, y: 6 }}`); feedback on press, hover and toggle takes 150 ms or less (`transition-colors duration-150`). Only opacity and transform, and nothing under reduced motion.

## Layouts by kind

Use the window's width: a wide window gets a shell, not one narrow centred column. Inside a pane, size things to the pane, not the window: `AppShell`'s page is an `@container`, so a grid there takes `grid-cols-2 @5xl:grid-cols-4` and a pane of your own gets `@container` with `@md:` to `@6xl:` inside. The window's `md:` and `lg:` don't know how wide a pane is. Keep cards 220 px or wider: fewer columns rather than cramped ones.

- **Shell.** An app with several sections starts from the `app` starter: its `AppShell` (a 256 px sidebar with the app's name, the nav with counts and the person at the foot; a drawer on a phone) with a page per section. A top bar is enough for two or three. The active nav item wears the brand.
- **Dashboard.** One page, not a whole app: a page header with the period and one action, a stat row (four tiles, two to a row on a narrow page), then the centrepiece (a chart beside a short list), then the full table.
- **List-detail.** The list (search on top, 320 to 380 px) beside the chosen item; on a phone the list fills the screen and the item opens over it with a back button.
- **Tool.** Input beside the result: the form on the left, what it makes on the right, updated as the person types. On a phone the result follows the input.
- **Editor or canvas.** The work fills the window; tools sit at its edges in a slim bar or a side panel; properties of the selection on the right.
- **Wizard or booking.** Numbered steps with a summary beside them (the price, the choices so far), Back and Continue at the bottom; on a phone the summary folds into a bar.
- **Settings.** Sections down one column of about 720 px, each a label and its control on one row, saved as they change.
- **Reading.** One column of about 680 px, `text-base` or larger with a line height of 1.6, a slim top bar.

## Colour, hierarchy, words

- Neutrals do most of the work. The brand marks the primary action, the active nav item and progress.
- Statuses take green, amber and red (done, waiting or under way, a problem), gray when a status is neither (a draft, not started). Tags, categories and groups take the other tones (blue, violet, teal, pink), one tone per category everywhere in the app (`<Badge tone="teal">`), so a tag never reads as a status. Charts take `--chart-1` to `--chart-5`; in a product of its own `--chart-1` is the brand.
- One primary action per view. Left-aligned text; headings say what the group is.
- Sentence case everywhere. Buttons say what happens ("Add booking", "Send invoice"), never "Submit" or "OK". Labels are short nouns; a hint is one sentence. Numbers, money and dates go through `Intl.NumberFormat` and `Intl.DateTimeFormat` with `navigator.language`, with a non-breaking space between a number and its unit.

## Every state

- **Sample data first.** Start with realistic sample data (real names, amounts and dates, never lorem ipsum) so every state can be seen: long names, a full list, a status of each kind. Mark it as sample: `sample: true` on each item and the starters' `SampleNotice` over the list ("These are sample clients…" with Clear samples), so the person knows and can clear it. Clearing keeps their own items.
- **Empty:** after the samples are cleared, and for a person who starts fresh: what this is for and the first thing to do, with that action as a button (`Empty`). Not "No data".
- **Loading:** skeletons in the shape of what's coming (`<Skeleton className="h-4 w-32" />`), never a spinner over an empty page. Keep the layout still.
- **Error:** next to its cause, saying what went wrong and how to fix it, in plain words. Keep what the person typed. A failed load says so in place, with Try again.
- **Done:** show the result where they're looking; a background action gets a toast (`toast.success("Booking added")`), with Undo when it can be undone.
- **Many items:** search and filters once a list gets long; tables sort and page.

## On a phone (390 px)

The sidebar becomes a drawer behind a menu button, panes stack, stat tiles go two to a row, and nothing scrolls sideways, not even inside its own box: a table drops its minor columns (`hidden @2xl:table-cell`) or becomes stacked rows. Dialogs fill the width; buttons stay at least 36 px high.

## Access

Real elements: buttons for actions, links for places, a label for every field. Every icon-only button has an `aria-label`. Focus stays visible (the components draw it; never remove an outline without a `focus-visible` style). Text contrast is at least 4.5:1, which the tokens give you; check anything you colour yourself. Never colour alone: a status chip has its word. Escape closes, Enter submits.

## Links out

A pack's page never navigates away: a link opens in a new tab. Make it a real link, `<a href="https://…" target="_blank" rel="noreferrer">`, so it reads and behaves like one; `atelier.open(url)` in a click handler does the same. A link without `target`, and `javascript:`, `file:` and `data:` addresses, do nothing.

- **Hosts you know ahead** (your own site, the docs, a service's pages): name them in `permissions.network`. Their links open from a click, up to 5 a minute.
- **Any website** (a reading list, a link collection, bookmarks, search results, a dashboard that links out to whatever its rows point at): ask for `"permissions": { "links": "any" }`. The review card says "Opens links to any website in a new tab". Links open only right after a click or key press, only to public http and https sites (this computer and the local network stay in `permissions.network`), 5 a minute.
- **Neither**: show the address, selectable, with a copy button.

test_pack opens nothing: its result's `links` lists "would open <url>" for each link a playtest clicked, or why one was refused. Click your links in a playtest and check that list.

## React: code to start from

React starters carry the components below in `src/components/ui` (shadcn-style, on Radix) and `cn()` in `src/lib/utils.ts`; read one before you use it. Build pages on `AppShell`, `PageHeader`, `StatCard`, `Empty`, `SampleNotice` and `Card` rather than copies of them. Every import is a kit library or a file of the app's own.

`app/src/app.css`, a product of its own:

```css
@import "tailwindcss";
@import "atelier-kit/tailwind.css";
@import "tw-animate-css";
@import "atelier-kit/fonts/fraunces.css";

/* The brand: its colour in light, then in dark (calm there: lighter and less saturated, never candy), the
   text on it, and the controls (checkboxes, switches, progress) and the first chart series in it. */
:root {
  --brand: light-dark(#0f766e, #5fb3a9);
  --brand-ink: light-dark(#ffffff, #0c2a27);
  --control-accent: var(--brand);
  --control-accent-ink: var(--brand-ink);
  --chart-1: var(--brand);
}

/* Titles in Fraunces; the rest stays Inter (--font-body) unless you set it too. */
:root {
  --font-display: "Fraunces Variable", serif;
}
```

with `<html lang="en" data-density="comfortable">` in `index.html`.

The frame: the starter's `AppShell` (a sidebar that becomes a drawer on a phone) and `PageHeader`, with a page per section:

```tsx
import type { ReactNode } from 'react'
import { Anchor, CalendarDays, LayoutDashboard, Settings, Users } from 'lucide-react'
import { AppShell } from '@/components/ui/app-shell'
import { PageHeader } from '@/components/ui/page-header'

const NAV = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'bookings', label: 'Bookings', icon: CalendarDays, count: 12 },
  { id: 'guests', label: 'Guests', icon: Users },
  { id: 'settings', label: 'Settings', icon: Settings },
]

export function Shell({ page, onPage, title, description, actions, children }: { page: string; onPage: (id: string) => void; title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <AppShell
      name="Harbour desk"
      logo={
        <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
          <Anchor className="size-4" />
        </span>
      }
      nav={[{ items: NAV.map(({ id, label, icon, count }) => ({ label, icon, count, active: page === id, onSelect: () => onPage(id) })) }]}
      header={<span className="truncate font-medium">{NAV.find((item) => item.id === page)?.label}</span>}
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-4 @3xl:p-8">
        <PageHeader title={title} description={description} actions={actions} />
        {children}
      </div>
    </AppShell>
  )
}
```

A stat row of `StatCard`s, two to a row until the page has room for four tiles of 220 px:

```tsx
import { Anchor, CalendarCheck, Euro, Moon } from 'lucide-react'
import { StatCard } from '@/components/ui/stat-card'

const euro = new Intl.NumberFormat(navigator.language, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })

export function StatRow() {
  return (
    <div className="grid grid-cols-2 gap-4 @5xl:grid-cols-4">
      <StatCard label="Takings" value={euro.format(18240)} icon={Euro} change="+12.4%" meta="on last month" />
      <StatCard label="Bookings" value="128" icon={CalendarCheck} change="+8.1%" meta="on last month" />
      <StatCard label="Berths taken" value="86%" icon={Anchor} change="−2.3%" trend="down" meta="on last month" />
      <StatCard label="Average stay" value={'2.4 nights'} icon={Moon} change="+0.4" meta="on last month" />
    </div>
  )
}
```

A table that sorts (TanStack Table v8), drops its minor column on a narrow page, and has its empty state:

```tsx
import { useState } from 'react'
import { flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from '@tanstack/react-table'
import { ArrowUpDown, CalendarDays, Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Empty } from '@/components/ui/empty'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { cn, type Tone } from '@/lib/utils'

export type Booking = { id: string; guest: string; boat: string; arrives: string; nights: number; total: number; status: 'confirmed' | 'waiting' | 'cancelled'; sample?: boolean }

const euro = new Intl.NumberFormat(navigator.language, { style: 'currency', currency: 'EUR' })
const day = new Intl.DateTimeFormat(navigator.language, { weekday: 'short', day: 'numeric', month: 'short' })
const STATUS: Record<Booking['status'], { label: string; tone: Tone }> = {
  confirmed: { label: 'Confirmed', tone: 'green' },
  waiting: { label: 'Waiting', tone: 'amber' },
  cancelled: { label: 'Cancelled', tone: 'gray' },
}
// Left out on a narrow page, so the table never scrolls sideways.
const minor = (id: string) => id === 'status' && 'hidden @2xl:table-cell'

const columns: ColumnDef<Booking>[] = [
  {
    accessorKey: 'guest',
    header: 'Guest',
    cell: ({ row }) => (
      <div>
        <div className="font-medium">{row.original.guest}</div>
        <div className="text-xs text-muted-foreground">{row.original.boat}</div>
      </div>
    ),
  },
  { accessorKey: 'arrives', header: 'Arrives', cell: ({ row }) => day.format(new Date(row.original.arrives)) },
  { accessorKey: 'status', header: 'Status', cell: ({ row }) => <Badge tone={STATUS[row.original.status].tone}>{STATUS[row.original.status].label}</Badge> },
  { accessorKey: 'total', header: 'Total', cell: ({ row }) => euro.format(row.original.total) },
]

export function BookingsTable({ data, onAdd }: { data: Booking[]; onAdd: () => void }) {
  const [sorting, setSorting] = useState<SortingState>([{ id: 'arrives', desc: false }])
  const table = useReactTable({ data, columns, state: { sorting }, onSortingChange: setSorting, getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel() })

  if (data.length === 0) {
    return (
      <Card>
        <Empty icon={CalendarDays} title="No bookings yet" description="Each booking shows here with its guest, arrival and total." action={<Button onClick={onAdd}><Plus /> Add booking</Button>} />
      </Card>
    )
  }

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => {
                const sorted = header.column.getIsSorted()
                return (
                  <TableHead key={header.id} className={cn(header.column.id === 'total' && 'text-right', minor(header.column.id))} aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}>
                    <button type="button" onClick={header.column.getToggleSortingHandler()} className="inline-flex items-center gap-1 transition-colors duration-150 hover:text-foreground">
                      {flexRender(header.column.columnDef.header, header.getContext())}
                      <ArrowUpDown className="size-3.5 opacity-60" />
                    </button>
                  </TableHead>
                )
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <TableCell key={cell.id} className={cn(cell.column.id === 'total' && 'text-right tabular-nums', minor(cell.column.id))}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  )
}
```

A form in a dialog (Field with react-hook-form and zod):

```tsx
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

const schema = z.object({
  guest: z.string().trim().min(2, 'Write the guest’s name.'),
  boat: z.string().trim().min(1, 'Which boat is it?'),
  nights: z.number({ message: 'How many nights?' }).int().min(1, 'At least one night.').max(30, 'Thirty nights at most.'),
})
type NewBooking = z.infer<typeof schema>

export function AddBooking({ onAdd }: { onAdd: (booking: NewBooking) => void }) {
  const [open, setOpen] = useState(false)
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<NewBooking>({ resolver: zodResolver(schema), defaultValues: { guest: '', boat: '', nights: 2 } })

  const submit = (values: NewBooking) => {
    onAdd(values)
    toast.success(`Booked ${values.guest}`)
    reset()
    setOpen(false)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> Add booking
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit(submit)} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Add a booking</DialogTitle>
            <DialogDescription>It shows on today's arrivals straight away.</DialogDescription>
          </DialogHeader>
          <Field data-invalid={!!errors.guest}>
            <FieldLabel htmlFor="guest">Guest</FieldLabel>
            <Input id="guest" autoComplete="off" aria-invalid={!!errors.guest} {...register('guest')} />
            <FieldError>{errors.guest?.message}</FieldError>
          </Field>
          <div className="grid gap-5 sm:grid-cols-[1fr_8rem]">
            <Field data-invalid={!!errors.boat}>
              <FieldLabel htmlFor="boat">Boat</FieldLabel>
              <Input id="boat" aria-invalid={!!errors.boat} {...register('boat')} />
              <FieldError>{errors.boat?.message}</FieldError>
            </Field>
            <Field data-invalid={!!errors.nights}>
              <FieldLabel htmlFor="nights">Nights</FieldLabel>
              <Input id="nights" type="number" inputMode="numeric" className="tabular-nums" aria-invalid={!!errors.nights} {...register('nights', { valueAsNumber: true })} />
              <FieldDescription>Up to 30.</FieldDescription>
              <FieldError>{errors.nights?.message}</FieldError>
            </Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              Add booking
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
```

A chart in a `Card` (recharts 3 in the chart component's `ChartContainer`, which sets `--color-<key>` from its config):

```tsx
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'

const euro = new Intl.NumberFormat(navigator.language, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
const config = { takings: { label: 'Takings', color: 'var(--chart-1)' } } satisfies ChartConfig
const WEEK = [
  { day: 'Mon', takings: 1840 },
  { day: 'Tue', takings: 2210 },
  { day: 'Wed', takings: 1975 },
  { day: 'Thu', takings: 2630 },
  { day: 'Fri', takings: 3120 },
  { day: 'Sat', takings: 3480 },
  { day: 'Sun', takings: 2985 },
]

export function TakingsChart() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Takings</CardTitle>
        <CardDescription>This week, per day</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={config} className="aspect-auto h-60 w-full">
          <AreaChart data={WEEK} margin={{ left: 4, right: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} />
            <YAxis width={56} tickLine={false} axisLine={false} tickFormatter={(value: number) => euro.format(value)} />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Area dataKey="takings" type="monotone" stroke="var(--color-takings)" strokeWidth={2} fill="var(--color-takings)" fillOpacity={0.12} />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}
```

Other kit libraries keep their usual APIs: sonner's `<Toaster />` once at the root, cmdk for a command palette, vaul for a drawer, react-day-picker v9's `DayPicker`, motion/react for entrances, zustand for shared state, react-router 8's `HashRouter`, date-fns by named import. Keep data in `atelier.storage` (the starters' `src/lib/storage.ts`), never only in memory.

## Kit apps and build_app: {brand} UI

A kit app links {brand} UI and imports its behaviour (`atelier-kit/ui.js` fills `data-icon` placeholders with lucide icons, opens the phone drawer, sorts tables, shows tooltips); `atelier_inspect({ guide: "ui" })` lists every part. A shell on it:

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harbour desk</title>
<link rel="stylesheet" href="/__atelier/kit/1/atelier-kit/ui.css">
<link rel="stylesheet" href="./app.css">
<script type="module" src="./main.js"></script>
</head>
<body>
<div class="ax-shell">
  <aside class="ax-sidebar">
    <div class="ax-sidebar__brand"><span class="ax-tile ax-tile--brand"><span data-icon="anchor"></span></span>Harbour desk</div>
    <nav class="ax-nav" aria-label="Main">
      <div class="ax-nav__section">
        <a class="ax-nav__item" href="#" aria-current="page"><span data-icon="layout-dashboard"></span><span>Overview</span></a>
        <a class="ax-nav__item" href="#bookings"><span data-icon="calendar-days"></span><span>Bookings</span><span class="ax-nav__count">12</span></a>
      </div>
    </nav>
  </aside>
  <header class="ax-topbar">
    <button class="ax-btn ax-btn--ghost ax-btn--icon ax-btn--sm ax-shell__menu" aria-label="Menu"><span data-icon="panel-left"></span></button>
    <span class="ax-spacer"></span>
  </header>
  <main class="ax-main">
    <div class="ax-page">
      <header class="ax-page-header">
        <div class="ax-page-header__text">
          <h1 class="ax-page-header__title">Overview</h1>
          <p class="ax-page-header__subtitle">Berths, arrivals and takings this week.</p>
        </div>
        <div class="ax-page-header__actions"><button class="ax-btn ax-btn--primary" id="add"><span data-icon="plus"></span>Add booking</button></div>
      </header>
      <div class="ax-stats">
        <div class="ax-stat"><div class="ax-stat__label">Takings<span data-icon="euro"></span></div><div class="ax-stat__value">€18,240</div><div class="ax-stat__meta"><span class="ax-delta ax-delta--up">+12%</span> on last week</div></div>
        <div class="ax-stat"><div class="ax-stat__label">Berths taken<span data-icon="anchor"></span></div><div class="ax-stat__value">86%</div><progress class="ax-progress" max="100" value="86" aria-label="Berths taken"></progress></div>
      </div>
      <section class="ax-card">
        <div class="ax-card__header"><div><h2 class="ax-card__title">Takings</h2><p class="ax-card__desc">Per day</p></div></div>
        <div id="takings"></div>
      </section>
    </div>
  </main>
</div>
</body>
</html>
```

```js
import { dialog, h, toast } from 'atelier-kit/ui.js'
import { bar } from 'atelier-kit/chart.js'

const euro = new Intl.NumberFormat(navigator.language, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
bar('#takings', { labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], values: [1840, 2210, 1975, 2630, 3120, 3480, 2985] }, { height: 220, format: (v) => euro.format(v) })

document.querySelector('#add').addEventListener('click', async () => {
  const guest = h('input', { class: 'ax-input', id: 'guest', autocomplete: 'off' })
  const answer = await dialog({
    title: 'Add a booking',
    body: h('div', { class: 'ax-field' }, h('label', { class: 'ax-label', for: 'guest' }, 'Guest'), guest),
    actions: [{ label: 'Cancel', variant: 'ghost' }, { label: 'Add booking', value: 'add', variant: 'primary' }],
  })
  if (answer === 'add' && guest.value.trim()) toast(`Booked ${guest.value.trim()}`, { tone: 'success' })
})
```

A build_app app gets {brand} UI in its head already and has no network, so it uses the same classes and draws its few icons inline in lucide's style (`viewBox="0 0 24 24"`, 2 px round strokes) as `svg.ax-icon`.

A kit app's brand is the same `:root` block as in `app.css` above, in its own stylesheet, with `<html data-density="comfortable">` for an app of its own.

The tokens, for CSS of your own (each switches between light and dark by itself):

- Surfaces `--bg-page`, `--bg-raised`, `--bg-subtle`, `--bg-muted`, `--bg-hover`, `--bg-active`, `--bg-selected`. Text `--text-primary`, `--text-secondary`, `--text-tertiary`, `--text-disabled`. Lines `--border-subtle`, `--border-default`, `--border-strong`.
- The brand `--brand`, `--brand-ink`, `--brand-soft` (ink until the app sets one), and `--control-accent`, `--control-accent-ink` for checked controls and progress (the companion's colour until the brand block sets them). The companion `--accent`, `--accent-soft`, `--accent-text`. State `--status-success`, `--status-needs-input`, `--status-error`, `--status-working`, each with `-soft`. Tones `--tone-green`, `-blue`, `-amber`, `-red`, `-violet`, `-teal`, `-pink`, `-gray`, each with `-soft`. Series `--chart-1` to `--chart-5`.
- Space `--space-1` (4 px) to `--space-12` (48 px). Radius `--radius-control` 9, `--radius-md` 12, `--radius-card` 14, `--radius-lg` 18, `--radius-pill`. Type `--text-sm` 12, `--text-md` 13, `--text-ui` 14, `--text-lg` 15, `--text-xl` 18, `--text-2xl` 24, `--text-3xl`, `--text-4xl` (each a step larger at comfortable density); `--font-body` (Inter by default), `--font-display` (the body font until set), `--font-mono`. Depth `--shadow-xs`, `--shadow-sm`, `--shadow-md`. Motion `--dur-fast`, `--dur-base`, `--ease-standard`, `--ease-out`.

## What makes an app look generic (leave it out)

- Gradient text, glows, neon and frosted glass; a purple gradient hero.
- Everything centred in one narrow column on a wide window.
- Cards inside cards; a card around every item; the same rounded box repeated down the page.
- Several primary buttons on one view; arrows tacked onto labels; "✨" for anything the companion does.
- Emoji as icons or in headings; icons drawn by hand when lucide has them.
- Colours written out instead of tokens and theme names; Tailwind's default palette (`bg-blue-500`) instead of `bg-primary` and the tones.
- Lorem ipsum, "Item 1", "John Doe" and other placeholder data; sample data nobody can tell is a sample.
- Uppercase labels on every tile and card.
- A thick coloured stripe along a box's edge; a huge number over a tiny label as the centre of the page; a stat row over a table with no centrepiece.

## Before you say it's done

Each write lists compile problems: fix them first. test_pack shows the app in light, dark and on a 390 px phone and lists design findings, each with where it is and the fix (build_app shows light and dark). Click through the main flow with steps (`{ click: "Add booking" }`, `{ type: "Mira" }`, `{ capture: "added" }`). Look at every picture: is anything cut off, cramped, misaligned, low in contrast or empty without explanation? Does it still hold together in dark and on the phone? Fix it and test again, then tell the person what it does and how to use it in two or three sentences.
