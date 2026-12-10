import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** Joins class names; a later Tailwind class wins over an earlier one it conflicts with. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Tones colour badges, dots and avatars. Statuses take green, amber and red (done, waiting, a
 * problem), gray for one that is neither; tags, categories and people take the others (blue, violet,
 * teal, pink), so a tag never reads as a status. Each reads as text on its own soft fill in light
 * and dark. Never use a tone for the main action: that's primary.
 */
export const tones = {
  gray: 'bg-tone-gray-soft text-tone-gray',
  green: 'bg-tone-green-soft text-tone-green',
  blue: 'bg-tone-blue-soft text-tone-blue',
  amber: 'bg-tone-amber-soft text-tone-amber',
  red: 'bg-tone-red-soft text-tone-red',
  violet: 'bg-tone-violet-soft text-tone-violet',
  teal: 'bg-tone-teal-soft text-tone-teal',
  pink: 'bg-tone-pink-soft text-tone-pink',
  brand: 'bg-primary-soft text-primary',
} as const

export type Tone = keyof typeof tones

/** Initials for an avatar: "Lena Vogel" → "LV". */
export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('')
}
