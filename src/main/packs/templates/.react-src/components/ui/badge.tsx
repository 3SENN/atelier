import { cva, type VariantProps } from 'class-variance-authority'
import { Slot } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn, tones } from '@/lib/utils'

// A status or a tag. A status's tone is green (done), amber (waiting) or red (a problem), gray when
// it is neither; a tag's is blue, violet, teal or pink. The word is always there too.
const badgeVariants = cva("inline-flex h-5 w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-xs font-semibold [&>svg]:pointer-events-none [&>svg:not([class*='size-'])]:size-3", {
  variants: {
    tone: tones,
    variant: { soft: '', outline: 'bg-transparent ring-1 ring-inset ring-border' },
  },
  defaultVariants: { tone: 'gray', variant: 'soft' },
})

export function Badge({ className, tone, variant, asChild = false, ...props }: ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'span'
  return <Comp data-slot="badge" className={cn(badgeVariants({ tone, variant }), className)} {...props} />
}

export { badgeVariants }
