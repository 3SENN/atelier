import { RadioGroup as RadioGroupPrimitive } from 'radix-ui'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/utils'

export function RadioGroup({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root data-slot="radio-group" className={cn('grid gap-3', className)} {...props} />
}

// Chosen in --control-accent: the companion's colour, until the app's brand recipe in app.css sets
// --control-accent: var(--brand) and --control-accent-ink: var(--brand-ink). Setting --brand alone leaves it.
export function RadioGroupItem({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="radio-group-item"
      className={cn(
        'peer grid aspect-square size-4 shrink-0 place-content-center rounded-full border border-input bg-card shadow-xs transition-[background-color,border-color] duration-100 outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-(--control-accent) data-[state=checked]:bg-(--control-accent)',
        className,
      )}
      {...props}
    >
      <RadioGroupPrimitive.Indicator data-slot="radio-group-indicator" className="size-1.5 rounded-full bg-(--control-accent-ink)" />
    </RadioGroupPrimitive.Item>
  )
}
