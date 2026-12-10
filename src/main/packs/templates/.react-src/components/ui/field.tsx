import type { ComponentProps } from 'react'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

// A form's fields: a label, the control, a hint and the error, spaced the same everywhere.
// With react-hook-form, wrap each in a Controller and pass fieldState.invalid and its error.

export function FieldSet({ className, ...props }: ComponentProps<'fieldset'>) {
  return <fieldset data-slot="field-set" className={cn('flex flex-col gap-4', className)} {...props} />
}

export function FieldLegend({ className, ...props }: ComponentProps<'legend'>) {
  return <legend data-slot="field-legend" className={cn('mb-1 font-display text-sm font-semibold', className)} {...props} />
}

export function FieldGroup({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="field-group" className={cn('flex w-full flex-col gap-4', className)} {...props} />
}

export function Field({ className, orientation = 'vertical', ...props }: ComponentProps<'div'> & { orientation?: 'vertical' | 'horizontal' }) {
  return (
    <div
      role="group"
      data-slot="field"
      data-orientation={orientation}
      className={cn('group/field flex w-full gap-2 data-[invalid=true]:text-destructive', orientation === 'horizontal' ? 'flex-row items-center [&>[data-slot=field-label]]:flex-auto' : 'flex-col', className)}
      {...props}
    />
  )
}

export function FieldContent({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="field-content" className={cn('flex flex-1 flex-col gap-1 leading-snug', className)} {...props} />
}

export function FieldLabel({ className, ...props }: ComponentProps<typeof Label>) {
  return <Label data-slot="field-label" className={cn('group-data-[disabled=true]/field:opacity-50', className)} {...props} />
}

export function FieldDescription({ className, ...props }: ComponentProps<'p'>) {
  return <p data-slot="field-description" className={cn('text-xs leading-normal text-muted-foreground', className)} {...props} />
}

/** The first error's message (react-hook-form's fieldState.error), or children. */
export function FieldError({ className, children, errors, ...props }: ComponentProps<'div'> & { errors?: Array<{ message?: string } | undefined> }) {
  const message = children ?? errors?.find((e) => e?.message)?.message
  if (!message) return null
  return (
    <div role="alert" data-slot="field-error" className={cn('text-xs font-medium text-destructive', className)} {...props}>
      {message}
    </div>
  )
}
