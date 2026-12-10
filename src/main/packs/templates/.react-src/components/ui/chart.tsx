import { createContext, useContext, type ComponentProps, type CSSProperties, type ReactNode } from 'react'
import * as Recharts from 'recharts'
import { cn } from '@/lib/utils'

// Charts on recharts, coloured from the theme. Name each series once in a config; its colour
// becomes --color-<key>, so marks use fill="var(--color-revenue)". Colours come from --chart-1…5
// (series 1 follows the brand once the app sets --chart-1: var(--brand)).
//
//   const config = { online: { label: 'Online', color: 'var(--chart-1)' } } satisfies ChartConfig
//   <ChartContainer config={config} className="h-64">
//     <BarChart data={rows}><Bar dataKey="online" fill="var(--color-online)" radius={4} /></BarChart>
//   </ChartContainer>

export type ChartConfig = Record<string, { label?: ReactNode; color?: string }>

const ChartContext = createContext<ChartConfig>({})

export function ChartContainer({ config, className, children, style, ...props }: ComponentProps<'div'> & { config: ChartConfig; children: ComponentProps<typeof Recharts.ResponsiveContainer>['children'] }) {
  const colours = Object.fromEntries(Object.entries(config).flatMap(([key, item]) => (item.color ? [[`--color-${key}`, item.color]] : [])))
  return (
    <ChartContext.Provider value={config}>
      <div
        data-slot="chart"
        style={{ ...colours, ...style } as CSSProperties}
        className={cn(
          "flex aspect-video justify-center text-xs tabular-nums [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border/70 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border [&_.recharts-layer]:outline-none [&_.recharts-surface]:outline-none [&_.recharts-sector]:outline-none",
          className,
        )}
        {...props}
      >
        <Recharts.ResponsiveContainer>{children}</Recharts.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  )
}

export const ChartTooltip = Recharts.Tooltip
export const ChartLegend = Recharts.Legend

interface Entry {
  dataKey?: string | number
  name?: string | number
  value?: unknown
  color?: string
  payload?: Record<string, unknown>
}

/** The tooltip's box: the label, then each series with its colour and value. */
export function ChartTooltipContent({ active, payload, label, formatter = (v) => String(v), hideLabel = false }: { active?: boolean; payload?: readonly Entry[]; label?: ReactNode; formatter?: (value: unknown, key: string) => ReactNode; hideLabel?: boolean }) {
  const config = useContext(ChartContext)
  if (!active || !payload?.length) return null
  return (
    <div className="grid min-w-36 gap-1.5 rounded-lg bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md ring-1 ring-border">
      {!hideLabel && label !== undefined && <div className="font-semibold">{label}</div>}
      {payload.map((entry) => {
        const key = String(entry.dataKey ?? entry.name ?? '')
        return (
          <div key={key} className="flex items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: config[key]?.color ?? entry.color }} />
            <span className="text-muted-foreground">{config[key]?.label ?? entry.name}</span>
            <span className="ml-auto pl-3 font-semibold tabular-nums">{formatter(entry.value, key)}</span>
          </div>
        )
      })}
    </div>
  )
}

/** The legend: each series' colour and label, from the config. */
export function ChartLegendContent({ payload, className }: { payload?: readonly Entry[]; className?: string }) {
  const config = useContext(ChartContext)
  if (!payload?.length) return null
  return (
    <div className={cn('flex flex-wrap items-center justify-center gap-4 pt-3 text-xs', className)}>
      {payload.map((entry) => {
        const key = String(entry.dataKey ?? entry.value ?? '')
        return (
          <div key={key} className="flex items-center gap-1.5 text-muted-foreground">
            <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: config[key]?.color ?? entry.color }} />
            {config[key]?.label ?? String(entry.value ?? key)}
          </div>
        )
      })}
    </div>
  )
}
