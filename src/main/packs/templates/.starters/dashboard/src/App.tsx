import { type ColumnDef, flexRender, getCoreRowModel, getFilteredRowModel, getPaginationRowModel, getSortedRowModel, type SortingState, useReactTable } from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ArrowUpDown, BarChart3, ChevronLeft, ChevronRight, Coffee, Download, LayoutDashboard, Package, Plus, Receipt, Repeat, Search, ShoppingBag, Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts'
import { toast } from 'sonner'
import { AppShell } from '@/components/ui/app-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { Empty } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { PageHeader } from '@/components/ui/page-header'
import { Progress } from '@/components/ui/progress'
import { SampleNotice } from '@/components/ui/sample-notice'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { StatCard } from '@/components/ui/stat-card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { reportState } from '@/lib/atelier'
import { useStoredState } from '@/lib/storage'
import { cn, type Tone } from '@/lib/utils'
import { DAILY, type Order, type OrderStatus, ORDERS, TOP_PRODUCTS } from './data'

const APP_NAME = '%APP_NAME%'
const NO_ORDERS: Order[] = []

// Money and dates in the person's own locale.
const eur = new Intl.NumberFormat(navigator.language, { style: 'currency', currency: 'EUR' })
const eurWhole = new Intl.NumberFormat(navigator.language, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })
const day = new Intl.DateTimeFormat(navigator.language, { day: 'numeric', month: 'short' })

const STATUS: Record<OrderStatus, { label: string; tone: Tone }> = {
  paid: { label: 'Paid', tone: 'gray' },
  packing: { label: 'Packing', tone: 'amber' },
  shipped: { label: 'Shipped', tone: 'green' },
  refunded: { label: 'Refunded', tone: 'red' },
}

// Columns a narrow page leaves out, so the table never scrolls sideways: order, customer and total stay.
const MINOR = new Set(['channel', 'status', 'date', 'items'])
const minor = (id: string) => MINOR.has(id) && 'hidden @2xl:table-cell'

const chartConfig = {
  shop: { label: 'Shop', color: 'var(--chart-1)' },
  wholesale: { label: 'Wholesale', color: 'var(--chart-2)' },
} satisfies ChartConfig

function SortHeader({ label, sorted, onSort, right = false }: { label: string; sorted: false | 'asc' | 'desc'; onSort: () => void; right?: boolean }) {
  const Icon = sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown
  return (
    <button type="button" onClick={onSort} className={`-mx-1 inline-flex items-center gap-1 rounded px-1 hover:text-foreground ${right ? 'flex-row-reverse' : ''}`}>
      {label}
      <Icon className={`size-3.5 ${sorted ? 'text-foreground' : 'opacity-60'}`} />
    </button>
  )
}

const columns: ColumnDef<Order>[] = [
  { accessorKey: 'id', header: 'Order', cell: ({ row }) => <span className="font-semibold">{row.original.id}</span> },
  { accessorKey: 'customer', header: ({ column }) => <SortHeader label="Customer" sorted={column.getIsSorted()} onSort={() => column.toggleSorting()} /> },
  { accessorKey: 'channel', header: 'Channel', cell: ({ row }) => <span className="text-muted-foreground">{row.original.channel}</span> },
  { accessorKey: 'status', header: 'Status', filterFn: 'equals', cell: ({ row }) => <Badge tone={STATUS[row.original.status].tone}>{STATUS[row.original.status].label}</Badge> },
  { accessorKey: 'date', header: ({ column }) => <SortHeader label="Date" sorted={column.getIsSorted()} onSort={() => column.toggleSorting()} />, cell: ({ row }) => day.format(new Date(row.original.date)) },
  { accessorKey: 'items', header: () => <div className="text-right">Items</div>, cell: ({ row }) => <div className="text-right">{row.original.items}</div> },
  {
    accessorKey: 'total',
    header: ({ column }) => (
      <div className="text-right">
        <SortHeader label="Total" right sorted={column.getIsSorted()} onSort={() => column.toggleSorting()} />
      </div>
    ),
    cell: ({ row }) => <div className="text-right font-medium">{eur.format(row.original.total)}</div>,
  },
]

export function App() {
  const [period, setPeriod] = useState('14d')
  const [sorting, setSorting] = useState<SortingState>([{ id: 'date', desc: true }])
  const [search, setSearch] = useState('')
  // The figures here are samples until the app reads the shop's own; Clear samples shows the empty state.
  const { value: sample, setValue: setSample, status: loading } = useStoredState('sample', true)
  const table = useReactTable({
    data: sample ? ORDERS : NO_ORDERS,
    columns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize: 8 } },
  })
  const status = (table.getColumn('status')?.getFilterValue() as OrderStatus | undefined) ?? 'all'
  const rows = table.getRowModel().rows
  const { pageIndex, pageSize } = table.getState().pagination
  const matching = table.getFilteredRowModel().rows.length

  useEffect(() => reportState({ sample, rows: rows.length, matching, page: pageIndex + 1, sorting: sorting.map((s) => `${s.id} ${s.desc ? 'desc' : 'asc'}`).join(', ') }), [sample, rows.length, matching, pageIndex, sorting])

  return (
    <AppShell
      name={APP_NAME}
      logo={
        <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
          <Coffee className="size-4" />
        </span>
      }
      nav={[
        {
          items: [
            { label: 'Overview', icon: LayoutDashboard, active: true },
            { label: 'Orders', icon: ShoppingBag, count: sample ? ORDERS.length : undefined },
            { label: 'Products', icon: Package, count: 18 },
            { label: 'Customers', icon: Users },
            { label: 'Reports', icon: BarChart3 },
          ],
        },
      ]}
      header={
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="truncate">{APP_NAME}</span>
          <ChevronRight className="size-3.5 shrink-0" />
          <span className="truncate font-medium text-foreground">Overview</span>
        </nav>
      }
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-4 @3xl:p-8">
        <PageHeader
          title="This fortnight"
          description="Sales across the shop and wholesale, 27 November to 10 December."
          actions={
            <>
              <Tabs value={period} onValueChange={setPeriod}>
                <TabsList>
                  <TabsTrigger value="7d">7 days</TabsTrigger>
                  <TabsTrigger value="14d">14 days</TabsTrigger>
                  <TabsTrigger value="30d">30 days</TabsTrigger>
                </TabsList>
              </Tabs>
              <Button variant="outline" onClick={() => toast('Orders exported', { description: '46 orders, as a CSV file' })}>
                <Download /> Export
              </Button>
              <Button onClick={() => toast.success('New order started')}>
                <Plus /> New order
              </Button>
            </>
          }
        />
        {loading === 'ready' && !sample ? (
          <Card>
            <Empty icon={ShoppingBag} title="No orders yet" description="Your orders, revenue and best sellers show here once the app reads them from your shop." action={<Button variant="outline" onClick={() => setSample(true)}>Show the samples again</Button>} />
          </Card>
        ) : (
          <>
            {sample && <SampleNotice onClear={() => setSample(false)}>These orders and figures are samples, so you can see how it works.</SampleNotice>}

            <div className="grid grid-cols-2 gap-4 @5xl:grid-cols-4">
              <StatCard label="Revenue" value={eurWhole.format(12480)} icon={Receipt} change="+8.2%" meta="on last fortnight" />
              <StatCard label="Orders" value="342" icon={ShoppingBag} change="+21" meta="on last fortnight" />
              <StatCard label="Average order" value={eur.format(36.49)} icon={Coffee} change="−€1.20" trend="down" meta="on last fortnight" />
              <StatCard label="Repeat rate" value="61%" icon={Repeat}>
                <Progress value={61} className="mt-2" aria-label="Repeat rate" />
              </StatCard>
            </div>

            <div className="grid gap-4 @4xl:grid-cols-3">
              <Card className="@4xl:col-span-2">
                <CardHeader>
                  <CardTitle>Revenue</CardTitle>
                  <CardDescription>Per day, by channel</CardDescription>
                  <CardAction>
                    <Badge variant="outline">Week 49–50</Badge>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  <ChartContainer config={chartConfig} className="aspect-auto h-64 w-full">
                    <BarChart data={DAILY} margin={{ top: 4, right: 4, left: -12, bottom: 0 }}>
                      <CartesianGrid vertical={false} strokeDasharray="3 3" />
                      <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" minTickGap={16} />
                      <YAxis tickLine={false} axisLine={false} width={52} tickFormatter={(v: number) => (v >= 1000 ? `€${(v / 1000).toFixed(1)}k` : `€${v}`)} />
                      <ChartTooltip cursor={{ fill: 'var(--color-muted)' }} content={<ChartTooltipContent formatter={(v) => eur.format(Number(v))} />} />
                      <ChartLegend content={<ChartLegendContent />} />
                      <Bar dataKey="shop" stackId="revenue" fill="var(--color-shop)" />
                      <Bar dataKey="wholesale" stackId="revenue" fill="var(--color-wholesale)" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ChartContainer>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Best sellers</CardTitle>
                  <CardDescription>Units sold this fortnight</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {TOP_PRODUCTS.map((p) => (
                    <div key={p.name} className="flex flex-col gap-1.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate">{p.name}</span>
                        <span className="text-xs font-semibold tabular-nums">{p.units}</span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-chart-1" style={{ width: `${(p.units / TOP_PRODUCTS[0]!.units) * 100}%` }} />
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>

            <Card className="gap-0 py-0">
              <div className="flex flex-wrap items-center gap-2 border-b p-3">
                <h2 className="mr-auto pl-1 font-display text-sm font-semibold">Recent orders</h2>
                <label className="relative w-full sm:w-60">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search orders" aria-label="Search orders" className="pl-9" />
                </label>
                <Select value={status} onValueChange={(v) => table.getColumn('status')?.setFilterValue(v === 'all' ? undefined : v)}>
                  <SelectTrigger className="w-36" aria-label="Status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All statuses</SelectItem>
                    {(Object.keys(STATUS) as OrderStatus[]).map((s) => (
                      <SelectItem key={s} value={s}>
                        {STATUS[s].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {rows.length === 0 ? (
                <Empty icon={Search} title="No orders match" description="Try another name or order number, or show every status." action={<Button variant="outline" onClick={() => { setSearch(''); table.resetColumnFilters() }}>Clear filters</Button>} />
              ) : (
                <Table>
                  <TableHeader>
                    {table.getHeaderGroups().map((group) => (
                      <TableRow key={group.id} className="hover:bg-transparent">
                        {group.headers.map((header) => (
                          <TableHead key={header.id} className={cn(minor(header.column.id))}>
                            {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                          </TableHead>
                        ))}
                      </TableRow>
                    ))}
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow key={row.id}>
                        {row.getVisibleCells().map((cell) => (
                          <TableCell key={cell.id} className={cn(minor(cell.column.id))}>
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <div className="flex items-center justify-between gap-3 border-t px-4 py-2.5 text-xs text-muted-foreground">
                <span className="tabular-nums">{matching === 0 ? 'No orders' : `${pageIndex * pageSize + 1}–${Math.min((pageIndex + 1) * pageSize, matching)} of ${matching} orders`}</span>
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon-sm" aria-label="Previous page" onClick={() => table.previousPage()} disabled={!table.getCanPreviousPage()}>
                    <ChevronLeft />
                  </Button>
                  <span className="px-1 tabular-nums">
                    Page {pageIndex + 1} of {Math.max(1, table.getPageCount())}
                  </span>
                  <Button variant="ghost" size="icon-sm" aria-label="Next page" onClick={() => table.nextPage()} disabled={!table.getCanNextPage()}>
                    <ChevronRight />
                  </Button>
                </div>
              </div>
            </Card>
          </>
        )}
      </div>
    </AppShell>
  )
}
