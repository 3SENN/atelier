import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn, tones, type Tone } from '@/lib/utils'

/**
 * What a list or a page shows when there's nothing in it yet: an icon in a tile, a line that says
 * what will be here, and the action that fills it ("Add a client"). Also for "no results" and errors.
 */
export function Empty({ icon: Icon, title, description, action, tone = 'gray', className }: { icon?: LucideIcon; title: ReactNode; description?: ReactNode; action?: ReactNode; tone?: Tone; className?: string }) {
  return (
    <div data-slot="empty" className={cn('flex flex-col items-center gap-1.5 px-4 py-12 text-center', className)}>
      {Icon && (
        <div className={cn('mb-2 grid size-12 place-items-center rounded-xl', tones[tone])}>
          <Icon className="size-5" />
        </div>
      )}
      <p className="font-display text-sm font-semibold">{title}</p>
      {description && <p className="max-w-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  )
}
