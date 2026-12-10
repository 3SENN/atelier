import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'

/**
 * One figure in a row of stats: a short label in sentence case, the value, and how it changed. Put
 * three or four in a grid that fits its pane (grid-cols-2 @5xl:grid-cols-4 inside an @container):
 * four across only where each gets about 220 px, and on a phone a label and figure short enough
 * to stay on one line each. children go underneath: a progress bar, a sparkline.
 */
export function StatCard({ label, value, icon: Icon, change, trend = 'up', meta, children, className }: { label: ReactNode; value: ReactNode; icon?: LucideIcon; change?: ReactNode; trend?: 'up' | 'down' | 'flat'; meta?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <Card className={cn('gap-1 px-(--card-padding)', className)}>
      <div className="flex items-center justify-between gap-2 text-muted-foreground">
        <span className="text-sm font-medium">{label}</span>
        {Icon && <Icon className="size-4" />}
      </div>
      <div className="mt-1 font-display text-2xl leading-tight font-semibold tracking-tight tabular-nums">{value}</div>
      {(change || meta) && (
        <div className="text-xs text-muted-foreground">
          {change && <span className={cn('font-semibold tabular-nums', trend === 'up' ? 'text-tone-green' : trend === 'down' ? 'text-tone-red' : 'text-foreground')}>{change}</span>} {meta}
        </div>
      )}
      {children}
    </Card>
  )
}
