// Menu variants + happy hour — pure functions, safe on both server and client.
//
// A VARIANT is a named subset of the one menu: "רגיל" shows everything,
// "יום שישי" hides the items the kitchen isn't doing. Variants store only what
// they EXCLUDE, so an item added to the menu next month appears everywhere by
// default and never silently goes missing from a variant nobody re-checked.
//
// HAPPY HOUR is separate and orthogonal: a time window plus percentage rules.
// It changes prices, not which items exist, so the two never fight.

import type { MenuCategory, MenuItem } from './types'

// ---------------------------------------------------------------- identity

const UID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

export function mintUid(): string {
  let s = ''
  for (let i = 0; i < 10; i++) s += UID_ALPHABET[Math.floor(Math.random() * UID_ALPHABET.length)]
  return s
}

/**
 * Give every item a `uid`, leaving existing ones untouched. Idempotent, and
 * deliberately non-destructive: it only ever ADDS a field, so running it
 * against a menu that already has uids is a no-op and old clients that don't
 * know about uids keep working.
 *
 * Returns the categories plus whether anything changed, so a caller can skip
 * a pointless write.
 */
export function ensureUids(categories: MenuCategory[]): {
  categories: MenuCategory[]
  changed: boolean
} {
  let changed = false
  const seen = new Set<string>()

  const next = categories.map((cat) => ({
    ...cat,
    items: (cat.items ?? []).map((item) => {
      // Regenerate on collision too — a duplicated item (the owner copying a
      // row) would otherwise share identity with its source, and excluding one
      // would silently exclude both.
      if (item.uid && !seen.has(item.uid)) {
        seen.add(item.uid)
        return item
      }
      let uid = mintUid()
      while (seen.has(uid)) uid = mintUid()
      seen.add(uid)
      changed = true
      return { ...item, uid }
    }),
  }))

  return { categories: next, changed }
}

// ---------------------------------------------------------------- variants

export interface MenuVariant {
  id: string
  name: { he?: string; en?: string; ar?: string }
  /** Item uids this variant hides. Empty = the full menu. */
  excludedUids: string[]
  isDefault: boolean
  sortOrder: number | null
  /** Applies automatically during its window, reverting to default outside. */
  scheduleEnabled: boolean
  /** JS getDay(): 0=Sunday … 5=Friday. Empty = every day. */
  scheduleDays: number[]
  scheduleStart: string | null
  scheduleEnd: string | null
  /** The manually-chosen version, used when no schedule is open. */
  isActive: boolean
  /**
   * ISO instant this version stops being live — the "the cook is out tonight,
   * put the short menu up until 4am" case. Null means it stays until someone
   * changes it. Nothing has to run when it passes: resolveVariant() just stops
   * choosing it, so the menu is already correct at 04:00:00 whether or not any
   * cleanup job ever fires.
   */
  activeUntil?: string | null
}

/** Has this version's temporary reign run out? False when it never had one. */
export function isTempExpired(v: MenuVariant, now: Date = new Date()): boolean {
  if (!v.activeUntil) return false
  const t = Date.parse(v.activeUntil)
  return Number.isFinite(t) && now.getTime() >= t
}

/** Weekday at the bar, not on the visitor's device. */
export function barDayOfWeek(now: Date = new Date()): number {
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jerusalem', weekday: 'short',
  }).format(now)
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name)
}

/** Is this version's window open right now? Same wrap-past-midnight rule as
 *  happy hour, and an empty day list means every day. */
export function isScheduleOpen(v: MenuVariant, now?: Date): boolean {
  if (!v.scheduleEnabled || !v.scheduleStart || !v.scheduleEnd) return false
  if (v.scheduleDays.length && !v.scheduleDays.includes(barDayOfWeek(now))) return false

  const start = toMinutes(v.scheduleStart)
  const end = toMinutes(v.scheduleEnd)
  const t = barTimeMinutes(now)
  return end > start ? t >= start && t < end : t >= start || t < end
}

/**
 * Which version the menu should show right now.
 *
 *   1. A scheduled version whose window is open wins — that's the whole point
 *      of scheduling: Friday takes over by itself.
 *   2. Otherwise the manually-selected version, UNLESS it is itself scheduled
 *      and currently closed, or its temporary deadline has passed. That's what
 *      makes the menu "revert back to normal when the timing expired" without
 *      anyone touching it — including at 4am, with the owner asleep.
 *   3. Otherwise the default.
 */
export function resolveVariant(
  variants: MenuVariant[],
  now?: Date,
): MenuVariant | null {
  if (!variants.length) return null

  const open = variants
    .filter((v) => isScheduleOpen(v, now))
    .sort((a, b) => (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9))
  if (open.length) return open[0]

  const active = variants.find((v) => v.isActive)
  if (active && !active.scheduleEnabled && !isTempExpired(active, now ?? new Date())) {
    return active
  }

  return variants.find((v) => v.isDefault) ?? null
}

/**
 * Drop excluded items, then drop any category left empty — a heading with
 * nothing under it reads as a loading bug, not a short menu.
 */
export function applyVariant(
  categories: MenuCategory[],
  excludedUids: string[] | null | undefined,
): MenuCategory[] {
  if (!excludedUids?.length) return categories
  const hidden = new Set(excludedUids)

  return categories
    .map((cat) => ({ ...cat, items: (cat.items ?? []).filter((i) => !i.uid || !hidden.has(i.uid)) }))
    .filter((cat) => cat.items.length > 0)
}

// ------------------------------------------------------------- happy hour

export interface HappyHourRule {
  /** A whole category (by category id) or a single item (by item uid). */
  scope: 'category' | 'item'
  id: string
  /** Percentage OFF, 1–90. */
  percent: number
}

export interface HappyHour {
  enabled: boolean
  /** "HH:MM", bar-local. `end` <= `start` means the window crosses midnight. */
  start: string
  end: string
  rules: HappyHourRule[]
}

export const HAPPY_HOUR_DEFAULT: HappyHour = {
  enabled: false,
  start: '11:00',
  end: '23:59',
  rules: [],
}

/** The bar is in Harish. A visitor's phone may be on any timezone, and using
 *  it would show tourists the wrong prices (and the wrong menu) — so always
 *  ask what time it is *at the bar*, never on the device. */
export function barTimeMinutes(now: Date = new Date()): number {
  const hhmm = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(now)
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
}

/**
 * The next moment the clock AT THE BAR reads hh:mm — "put the short menu up
 * until 4am" resolved into a real instant. Always in the future: asking for a
 * time that has already passed today means tomorrow.
 *
 * Found by stepping toward the answer and re-reading the bar clock rather than
 * by adding a UTC offset, because the offset is exactly what's untrustworthy:
 * Israel moves its clocks at 2am, so on two nights a year plain arithmetic
 * would set a 4am deadline that lands at 3am or 5am. Re-reading converges on
 * the right instant either way.
 */
export function nextBarTimeInstant(hh: number, mm: number, from: Date = new Date()): Date {
  const target = hh * 60 + mm

  let delta = target - barTimeMinutes(from)
  if (delta <= 0) delta += 1440
  let guess = new Date(from.getTime() + delta * 60_000)

  for (let i = 0; i < 3; i++) {
    let diff = target - barTimeMinutes(guess)
    if (diff === 0) break
    // Correct by the SHORT way round, so a DST hop nudges the guess by an hour
    // instead of throwing it a whole day.
    if (diff > 720) diff -= 1440
    if (diff < -720) diff += 1440
    guess = new Date(guess.getTime() + diff * 60_000)
  }

  // A correction can only ever pull the guess backwards by an hour or so; if
  // that lands it in the past, the answer is the following day.
  if (guess.getTime() <= from.getTime()) {
    guess = new Date(guess.getTime() + 1440 * 60_000)
  }
  return guess
}

/** Is the window open right now? Handles "11:00 until closing at 02:00", which
 *  wraps past midnight — the common case for a bar. */
export function isHappyHourActive(hh: HappyHour | null | undefined, now?: Date): boolean {
  if (!hh?.enabled || !hh.rules.length) return false
  const start = toMinutes(hh.start)
  const end = toMinutes(hh.end)
  const t = barTimeMinutes(now)
  return end > start ? t >= start && t < end : t >= start || t < end
}

export interface DiscountedItem extends MenuItem {
  /** Set only while a discount applies — the original, for strike-through. */
  originalPrice?: number | string | null
  discountPercent?: number
}

/**
 * Apply happy-hour percentages. Item rules beat category rules, so the owner
 * can discount a whole category and then set one item differently.
 *
 * Range prices ("52/208" — a glass/jug pair) are discounted part-by-part;
 * treating them as a number would produce NaN and wipe the price off the menu.
 * Anything non-numeric is left exactly as it was.
 */
export function applyHappyHour(
  categories: MenuCategory[],
  hh: HappyHour | null | undefined,
  now?: Date,
): MenuCategory[] {
  if (!isHappyHourActive(hh, now)) return categories

  const byCategory = new Map<string, number>()
  const byItem = new Map<string, number>()
  for (const r of hh!.rules) {
    if (r.scope === 'category') byCategory.set(r.id, r.percent)
    else byItem.set(r.id, r.percent)
  }

  return categories.map((cat) => {
    const catPercent = byCategory.get(cat.id)
    return {
      ...cat,
      items: (cat.items ?? []).map((item) => {
        const percent = (item.uid && byItem.get(item.uid)) ?? catPercent
        if (!percent) return item
        const discounted = discountPrice(item.price, percent)
        if (discounted === null) return item
        return {
          ...item,
          price: discounted,
          originalPrice: item.price,
          discountPercent: percent,
        } as DiscountedItem
      }),
    }
  })
}

/** Returns null when the price can't be discounted meaningfully. */
function discountPrice(
  price: number | string | null | undefined,
  percent: number,
): number | string | null {
  if (price === null || price === undefined || price === '') return null
  const factor = (100 - percent) / 100

  if (typeof price === 'number') return Math.round(price * factor)

  // "52/208" or "52 / 208" — discount each side, keep the separator.
  if (price.includes('/')) {
    const parts = price.split('/')
    const out = parts.map((p) => {
      const n = Number(p.trim())
      return Number.isFinite(n) ? String(Math.round(n * factor)) : p.trim()
    })
    return out.join('/')
  }

  const n = Number(price)
  return Number.isFinite(n) ? String(Math.round(n * factor)) : null
}

// ------------------------------------------------------------ display order

/**
 * The order customers see items in within a category (2026-12-06):
 * "חובה לטעום" and "חדש" float to the top, "אזל" sinks to the bottom, and
 * everything else keeps the owner's order. Sold out wins over a badge — a
 * must-try that can't be ordered shouldn't sit first. Stable, so the owner's
 * own ordering still decides within each group; display-only, the saved menu
 * is never reordered.
 */
type Rankable = Pick<MenuItem, 'available' | 'badges' | 'badge'>

/** 0 = must-try / new, 1 = everything else, 2 = sold out. */
export function displayRank(it: Rankable): number {
  if (it.available === false) return 2
  const b = it.badges ?? (it.badge ? [it.badge] : [])
  return b.includes('mustTry') || b.includes('new') ? 0 : 1
}

/** Indexes into `items`, in display order — for callers that must keep
 *  editing by the item's real position. */
export function displayIndexes(items: Rankable[]): number[] {
  return items
    .map((it, i) => ({ i, r: displayRank(it) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ i }) => i)
}

export function orderForDisplay<T extends Rankable>(items: T[]): T[] {
  return items
    .map((it, i) => ({ it, i, r: displayRank(it) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(({ it }) => it)
}
