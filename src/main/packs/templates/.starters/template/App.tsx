import { LayoutGrid, Sparkles } from 'lucide-react'
import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Empty } from '@/components/ui/empty'
import { PageHeader } from '@/components/ui/page-header'
import { reportState } from '@/lib/atelier'

const APP_NAME = '%APP_NAME%'

// The starting page. Write the brief in design.md first, then build the app here: the shell, list,
// dashboard and form patterns are in components/ui (app-shell, page-header, stat-card, table, chart…).
export function App() {
  useEffect(() => reportState({ ready: true }), [])
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b px-4 md:px-6">
        <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
          <LayoutGrid className="size-4" />
        </span>
        <span className="font-display font-semibold">{APP_NAME}</span>
      </header>
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
        <PageHeader title={APP_NAME} description="Nothing here yet." />
        <Card>
          <Empty
            icon={Sparkles}
            title="Start with the brief"
            description="Say who it’s for and the one job in design.md, then build the first screen in src/App.tsx. The app reloads as you save."
            action={<Button variant="outline" onClick={() => reportState({ ready: true, clicked: true })}>Got it</Button>}
          />
        </Card>
      </main>
    </div>
  )
}
