import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

/** Where content is still loading: the same size and place as what will be there. */
export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="skeleton" aria-hidden className={cn('animate-pulse rounded-md bg-muted', className)} {...props} />
}
