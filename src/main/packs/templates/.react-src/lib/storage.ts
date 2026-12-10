import { useCallback, useEffect, useRef, useState } from 'react'
import { atelier } from '@/lib/atelier'

// The app's saved data. In %BRAND% it goes to the app's own storage (atelier.storage: anything JSON
// can hold, up to 1 MB per pack, kept on this computer). Outside %BRAND%, localStorage stands in.

const local = {
  async get(key: string): Promise<unknown> {
    const text = localStorage.getItem(key)
    return text === null ? null : JSON.parse(text)
  },
  async set(key: string, value: unknown) {
    localStorage.setItem(key, JSON.stringify(value))
    return null
  },
  async remove(key: string) {
    localStorage.removeItem(key)
    return null
  },
}

const store = () => atelier?.storage ?? local

export const storage = {
  /** The saved value, or `fallback` when nothing is saved yet. */
  async get<T>(key: string, fallback: T): Promise<T> {
    const value = await store().get(key)
    return value === null || value === undefined ? fallback : (value as T)
  },
  async set<T>(key: string, value: T): Promise<void> {
    await store().set(key, value)
  },
  async remove(key: string): Promise<void> {
    await store().remove(key)
  },
}

type Status = 'loading' | 'ready' | 'error'

/**
 * State that's saved as it changes and read back when the app opens. `status` is "loading" until the
 * saved value is in (show a skeleton), "error" when it couldn't be read (show the error and `retry`).
 */
export function useStoredState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial)
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState<string | null>(null)
  const loaded = useRef(false)

  const load = useCallback(() => {
    setStatus('loading')
    storage
      .get(key, initial)
      .then((saved) => {
        loaded.current = true
        setValue(saved)
        setStatus('ready')
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err))
        setStatus('error')
      })
    // `initial` is only the first value: a new object each render mustn't reload.
  }, [key])

  useEffect(load, [load])

  const update = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const value = typeof next === 'function' ? (next as (prev: T) => T)(prev) : next
        // Never save over what's stored before it has been read.
        if (loaded.current) void storage.set(key, value).catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
        return value
      })
    },
    [key],
  )

  return { value, setValue: update, status, error, retry: load }
}
