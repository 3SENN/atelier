import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * The top of a page: an optional eyebrow (a short uppercase label over the title, such as the date or
 * the section; once a page at most), the title, a line under it, and the page's actions (one primary).
 */
export function PageHeader({ eyebrow, title, description, actions, className }: { eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <header data-slot="page-header" className={cn('flex flex-wrap items-end justify-between gap-x-6 gap-y-3', className)}>
      <div className="min-w-0">
        {eyebrow && <p className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{eyebrow}</p>}
        <h1 className="font-display text-2xl leading-tight font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
}
