import type { CSSProperties } from 'react'
import { Toaster as Sonner, type ToasterProps } from 'sonner'

// Toasts: put <Toaster /> in the app once (main.tsx does), then toast('Saved') or
// toast.success('Client added', { action: { label: 'Undo', onClick } }) from 'sonner'.
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="system"
      position="bottom-right"
      className="toaster group"
      style={
        {
          '--normal-bg': 'var(--color-popover)',
          '--normal-text': 'var(--color-popover-foreground)',
          '--normal-border': 'var(--color-border)',
          '--border-radius': 'var(--radius-lg)',
          fontFamily: 'var(--font-body)',
        } as CSSProperties
      }
      {...props}
    />
  )
}
