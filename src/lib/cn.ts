import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The named type sizes in src/app/globals.css (`--text-*`); without them a
// size such as `text-meta` would be taken for a colour and dropped.
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['cover', 'shelf', 'running', 'place', 'display', 'title', 'heading', 'body', 'meta', 'label', 'coord', 'words', 'question', 'prose'],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
