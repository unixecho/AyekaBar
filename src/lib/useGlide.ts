'use client'

// Glide animations for the menu editor (2026-12-06): rows slide to their new
// place when the list reorders (FLIP), new rows glide in, and rows leaving
// for 86 glide out and collapse before React removes them.
//
// Web Animations API rather than CSS classes: a reorder has to start from
// where the row WAS, which only exists as a measured number, and an exit has
// to be cancellable when the server says no.

import { useLayoutEffect, useRef, type RefObject } from 'react'

const EASE = 'cubic-bezier(0.22,1,0.36,1)'

export function reducedMotion(): boolean {
  return typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
}

/**
 * Slide the `[data-glide]` children of `container` from their old spot to
 * their new one whenever their ORDER changes. Positions are offsetTop, so
 * scrolling between renders doesn't read as movement, and nothing animates
 * when only heights change (an item expanding just pushes the rest down).
 */
export function useGlideReorder(container: RefObject<HTMLElement | null>) {
  const last = useRef<{ order: string; tops: Map<string, number> } | null>(null)

  useLayoutEffect(() => {
    const el = container.current
    if (!el) { last.current = null; return }
    const kids = Array.from(el.children).filter(
      (c): c is HTMLElement => c instanceof HTMLElement && !!c.dataset.glide,
    )
    const order = kids.map((k) => k.dataset.glide).join('|')
    const tops = new Map(kids.map((k) => [k.dataset.glide!, k.offsetTop]))
    const prev = last.current
    last.current = { order, tops }
    if (!prev || prev.order === order || reducedMotion()) return
    // Only a true reorder — the same rows in a new order. A row added or
    // removed has its own animation (glideIn / glideOut, which already closes
    // the gap), and sliding the others too would make them jump.
    if (prev.tops.size !== tops.size || kids.some((k) => !prev.tops.has(k.dataset.glide!))) return

    for (const k of kids) {
      const before = prev.tops.get(k.dataset.glide!)
      if (before === undefined) continue
      const dy = before - k.offsetTop
      if (!dy) continue
      k.animate(
        [
          { transform: `translateY(${dy}px)`, boxShadow: '0 14px 34px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,94,58,0.35)', zIndex: 2 },
          { transform: 'none', boxShadow: '0 0 0 0 rgba(0,0,0,0)', zIndex: 2 },
        ],
        { duration: 520, easing: EASE },
      )
    }
  })
}

/** A freshly added row: drops in from just above, out of a soft blur, with a
 *  brief warm glow so the eye finds it. */
export function glideIn(el: HTMLElement | null) {
  if (!el || reducedMotion()) return
  el.animate(
    [
      { opacity: 0, transform: 'translateY(-12px) scale(0.97)', filter: 'blur(6px)', boxShadow: '0 0 0 1px rgba(255,94,58,0)' },
      { opacity: 1, transform: 'none', filter: 'blur(0)', boxShadow: '0 0 0 1px rgba(255,94,58,0.55), 0 0 28px rgba(255,94,58,0.28)', offset: 0.55 },
      { opacity: 1, transform: 'none', filter: 'blur(0)', boxShadow: '0 0 0 1px rgba(255,94,58,0), 0 0 0 rgba(255,94,58,0)' },
    ],
    { duration: 900, easing: EASE },
  )
}

/**
 * A row going to 86: glides sideways (toward the reading end), blurs, and its
 * height folds to nothing so the rows below rise into the gap. Resolves once
 * it's out of sight. The returned undo() puts it back when the server refuses.
 */
export async function glideOut(el: HTMLElement | null, gap = 8): Promise<() => void> {
  if (!el || reducedMotion()) return () => {}
  const h = el.offsetHeight
  const rtl = getComputedStyle(el).direction === 'rtl'
  const anim = el.animate(
    [
      { opacity: 1, transform: 'none', filter: 'blur(0)', height: `${h}px`, marginBottom: '0px', overflow: 'hidden' },
      { opacity: 0, transform: `translateX(${rtl ? '-' : ''}36px) scale(0.96)`, filter: 'blur(5px)', height: `${h}px`, marginBottom: '0px', overflow: 'hidden', offset: 0.55 },
      // A negative margin the size of the parent's flex gap, so the collapse closes fully.
      { opacity: 0, transform: `translateX(${rtl ? '-' : ''}36px) scale(0.96)`, filter: 'blur(5px)', height: '0px', marginBottom: `-${gap}px`, paddingTop: '0px', paddingBottom: '0px', borderWidth: '0px', overflow: 'hidden' },
    ],
    { duration: 620, easing: EASE, fill: 'forwards' },
  )
  try { await anim.finished } catch { /* cancelled */ }
  return () => { anim.cancel(); glideIn(el) }
}
