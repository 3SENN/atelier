import { MenuIcon, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { cn, tones, type Tone } from '@/lib/utils'

export interface NavItem {
  label: string
  icon?: LucideIcon
  /** A coloured dot instead of an icon, for groups and tags. */
  dot?: Tone
  count?: ReactNode
  active?: boolean
  onSelect?: () => void
  href?: string
}

export interface NavSection {
  /** A small heading over the section; the first usually has none. */
  label?: string
  items: NavItem[]
}

/**
 * The app's frame: a 256 px sidebar (the app's name, its navigation, and something at the foot,
 * such as the person), a header bar, and the page. On a phone the sidebar moves into a sheet
 * behind a menu button in the header. The page (main) is an @container, so what's in it sizes to
 * the room it has with @md: to @6xl: rather than to the window.
 */
export function AppShell({ name, logo, nav, foot, header, children }: { name: ReactNode; logo?: ReactNode; nav: NavSection[]; foot?: ReactNode; header?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const sidebar = (onPick?: () => void) => (
    <>
      <div className="flex h-14 shrink-0 items-center gap-2.5 px-2 font-display font-semibold">
        {logo}
        <span className="truncate">{name}</span>
      </div>
      <nav aria-label="Main" className="flex flex-1 flex-col gap-5 overflow-y-auto">
        {nav.map((section, i) => (
          <div key={section.label ?? i} className="flex flex-col gap-0.5">
            {section.label && <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">{section.label}</p>}
            {section.items.map((item) => (
              <NavLink key={item.label} item={item} onPick={onPick} />
            ))}
          </div>
        ))}
      </nav>
      {foot && <div className="-mx-3 border-t border-sidebar-border px-3 pt-3">{foot}</div>}
    </>
  )
  return (
    <div className="flex min-h-dvh bg-background">
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col gap-2 border-r border-sidebar-border bg-sidebar px-3 pb-3 text-sidebar-foreground md:flex">{sidebar()}</aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b bg-background px-4 md:px-6">
          <Button variant="ghost" size="icon-sm" className="-ml-1 md:hidden" aria-label="Menu" onClick={() => setOpen(true)}>
            <MenuIcon />
          </Button>
          {header}
        </header>
        <main className="@container min-w-0 flex-1">{children}</main>
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" showClose={false} className="gap-2 bg-sidebar px-3 pb-3">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">The app’s sections</SheetDescription>
          {sidebar(() => setOpen(false))}
        </SheetContent>
      </Sheet>
    </div>
  )
}

function NavLink({ item, onPick }: { item: NavItem; onPick?: () => void }) {
  const Icon = item.icon
  const className = cn(
    'flex h-(--control-md) w-full shrink-0 items-center gap-2.5 rounded-lg px-2 text-left font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground',
    item.active && 'bg-primary-soft text-foreground hover:bg-primary-soft',
  )
  const pick = () => {
    item.onSelect?.()
    onPick?.()
  }
  const inner = (
    <>
      {Icon ? <Icon className={cn('size-4 shrink-0', item.active ? 'text-primary' : 'text-muted-foreground')} /> : item.dot ? <span className={cn('mx-1 size-2 shrink-0 rounded-full', tones[item.dot], 'bg-current')} /> : null}
      <span className="truncate">{item.label}</span>
      {item.count !== undefined && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{item.count}</span>}
    </>
  )
  return item.href ? (
    <a href={item.href} aria-current={item.active ? 'page' : undefined} className={className} onClick={pick}>
      {inner}
    </a>
  ) : (
    <button type="button" aria-current={item.active ? 'page' : undefined} className={className} onClick={pick}>
      {inner}
    </button>
  )
}
