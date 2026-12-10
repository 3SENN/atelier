import { Progress as ProgressPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

// Filled with --control-accent: the companion's colour, until the app's brand recipe in app.css sets
// --control-accent: var(--brand). Setting --brand alone leaves it.
export function Progress({ className, value, ...props }: ComponentProps<typeof ProgressPrimitive.Root>) {
  return (
    <ProgressPrimitive.Root data-slot="progress" value={value} className={cn('relative h-1.5 w-full overflow-hidden rounded-full bg-muted', className)} {...props}>
      <ProgressPrimitive.Indicator data-slot="progress-indicator" className="h-full w-full flex-1 rounded-full bg-(--control-accent) transition-transform duration-300" style={{ transform: `translateX(-${100 - (value ?? 0)}%)` }} />
    </ProgressPrimitive.Root>
  )
}
