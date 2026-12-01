'use client'

import { useCallback, useLayoutEffect, useRef } from 'react'

/** What can take focus: an element, or a place's own way of focusing. */
export type Focusable = { focus(): void }

/**
 * Focus that follows a change, asked for with the change: call `focusNext(to)`
 * beside the state that draws it. The first commit in which `find(to)` returns
 * something focuses it, in that commit, so focus is never left on the page
 * while an effect waits for a later task. Until then the request waits: a
 * target drawn only once something has loaded is focused when it is there.
 */
export function useFocusNext<T>(find: (to: T) => Focusable | null | undefined): (to: T) => void {
  const next = useRef<{ to: T } | null>(null)
  useLayoutEffect(() => {
    const target = next.current && find(next.current.to)
    if (!target) return
    next.current = null
    target.focus()
  })
  return useCallback((to: T) => {
    next.current = { to }
  }, [])
}
