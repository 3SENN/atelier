// What %BRAND% gives an app on window.atelier. It isn't there when the app runs outside %BRAND%
// (a plain browser, a test page), so everything here checks first.

export interface AtelierStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<null>
  remove(key: string): Promise<null>
  keys(): Promise<string[]>
}

export interface AtelierAi {
  /** Writes an answer with the person's AI; onText gets it piece by piece. Needs permissions.model. */
  stream(prompt: string, options?: { system?: string; tier?: 'fast' | 'smart'; maxTokens?: number; onText?: (text: string) => void }): Promise<string>
}

export interface Atelier {
  storage?: AtelierStorage
  ai?: AtelierAi
  test?: { ready(state: Record<string, unknown>): void }
}

export const atelier: Atelier | null = (globalThis as { atelier?: Atelier }).atelier ?? null

/** Tells test_pack's playtest what the app shows now. Does nothing outside a test. */
export function reportState(state: Record<string, unknown>) {
  atelier?.test?.ready(state)
}
