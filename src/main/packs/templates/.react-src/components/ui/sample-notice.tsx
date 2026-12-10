import { FlaskConical } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/**
 * Says that what's on screen is sample data, there so every state can be seen, and offers to clear
 * it. Mark each sample item with `sample: true` and show this while any is there; clearing keeps the
 * person's own items and, when none are left, shows the real empty state.
 */
export function SampleNotice({ children = 'These are samples, so you can see how it works.', onClear, clearLabel = 'Clear samples', className }: { children?: ReactNode; onClear: () => void; clearLabel?: string; className?: string }) {
  return (
    <div data-slot="sample-notice" role="note" className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed px-3 py-2 text-muted-foreground', className)}>
      <FlaskConical className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">{children}</p>
      <Button variant="outline" size="sm" onClick={onClear}>
        {clearLabel}
      </Button>
    </div>
  )
}
