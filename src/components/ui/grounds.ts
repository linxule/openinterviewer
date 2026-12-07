/**
 * What each study colour looks like, and the rule any colour goes through to
 * be one. Which colour a study stands on is data: `src/lib/protocol/ground.ts`.
 * `docs/design/DIRECTION.md` has the rule; `docs/design/contrast.mjs` checks
 * every colour here against `src/app/globals.css`.
 *
 * This file imports only a type and uses only syntax Node can strip, so the
 * contrast script reads it as it is.
 */
import type { Ground } from '@/lib/protocol/ground'

/** Each colour, in the order `GROUNDS` hands them out. */
export const GROUND_COLOURS = {
  vermilion: '#F5532F',
  forest: '#0B6B45',
  marigold: '#FFC61A',
  cobalt: '#1F45E0',
  pink: '#FF85B8',
  teal: '#006E6C',
  orange: '#FF7A1A',
  violet: '#6A30D9',
  mint: '#3DD68C',
  plum: '#641A52',
  sky: '#4CC3F5',
  lime: '#BFE030',
} as const satisfies Record<Ground, string>

/** Each colour's name for people: "Vermilion", "Forest". */
export const GROUND_WORDS: Record<Ground, string> = {
  vermilion: 'Vermilion',
  forest: 'Forest',
  marigold: 'Marigold',
  cobalt: 'Cobalt',
  pink: 'Pink',
  teal: 'Teal',
  orange: 'Orange',
  violet: 'Violet',
  mint: 'Mint',
  plum: 'Plum',
  sky: 'Sky',
  lime: 'Lime',
}

// The rule a colour goes through. Everything below is arithmetic on one colour.

type Rgb = readonly [number, number, number]

/** The luminance every marking ink has: 3.1:1 against a white sheet, and ink words on it at 6:1. */
export const MARK_LUMINANCE = 0.285
/** The luminance every study's nocturnal cloth has in Night: 5.1:1 under its marking ink and 14.6:1 under white ink. */
export const NIGHT_FIELD_LUMINANCE = 0.0155
/** The luminance of a study's wash: a calm surface of its hue that people read and write on, under ink words at 16:1. */
export const WASH_LUMINANCE = 0.86
/** The most a study's deep tone may be: its hue near black, the quote on a light field. */
export const DEEP_LUMINANCE = 0.055
/** Type on a ground must reach this against it (WCAG AA, body text). */
export const TYPE_CONTRAST = 4.5
/** Ink and paper, as type on a ground: the sheet's own two values. */
export const INK: Rgb = [17, 17, 17]
export const PAPER: Rgb = [255, 255, 255]

export function parseHex(hex: string): Rgb {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!match) throw new Error(`Not a colour: ${hex}`)
  const value = parseInt(match[1], 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

export function toHex(rgb: Rgb): string {
  return `#${rgb.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`.toUpperCase()
}

const linear = (channel: number) => {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}
const encoded = (value: number) => 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055)

export function luminance(rgb: Rgb): number {
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])
}

export function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}

/** OKLCH, the space in which a colour keeps its hue while its lightness moves. */
function toOklch(rgb: Rgb): [number, number, number] {
  const [r, g, b] = [linear(rgb[0]), linear(rgb[1]), linear(rgb[2])]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return [lightness, Math.hypot(a, bb), Math.atan2(bb, a)]
}

/** The linear sRGB of an OKLCH colour; outside 0..1 means the screen cannot show it. */
function fromOklch(lightness: number, chroma: number, hue: number): [number, number, number] {
  const a = chroma * Math.cos(hue)
  const b = chroma * Math.sin(hue)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

const shown = (rgb: readonly number[]) => rgb.every((value) => value >= -0.0005 && value <= 1.0005)

/** The colour at this lightness and hue, with as much of the chroma as a screen can show. */
function atLightness(lightness: number, chroma: number, hue: number): Rgb {
  let low = 0
  let high = chroma
  if (!shown(fromOklch(lightness, chroma, hue))) {
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2
      if (shown(fromOklch(lightness, middle, hue))) low = middle
      else high = middle
    }
    chroma = low
  }
  const [r, g, b] = fromOklch(lightness, chroma, hue).map((value) => Math.min(255, Math.max(0, encoded(Math.min(1, Math.max(0, value))))))
  return [Math.round(r), Math.round(g), Math.round(b)]
}

/** The colour moved, along its own hue, to the luminance asked for. */
function atLuminance(rgb: Rgb, target: number): Rgb {
  const [, chroma, hue] = toOklch(rgb)
  let low = 0
  let high = 1
  for (let step = 0; step < 32; step += 1) {
    const middle = (low + high) / 2
    if (luminance(atLightness(middle, chroma, hue)) < target) low = middle
    else high = middle
  }
  return atLightness(high, chroma, hue)
}

/**
 * A study colour's marking ink: the same hue, its lightness moved until its
 * luminance is `MARK_LUMINANCE`. Every ink then reads against the white sheet
 * and holds ink words, whatever the study's colour is.
 */
export function markOf(hex: string): string {
  return toHex(atLuminance(parseHex(hex), MARK_LUMINANCE))
}

/**
 * A study colour's nocturnal cloth in Night: the same hue at low luminance
 * (`NIGHT_FIELD_LUMINANCE`) and restrained chroma so the study's folio frame
 * stays present in the dark without glare, while holding its marking ink at
 * >5:1 and light ink at >14:1.
 */
export function nightFieldOf(hex: string): string {
  const [, chroma, hue] = toOklch(parseHex(hex))
  const c = Math.min(chroma * 0.42, 0.055)
  let low = 0
  let high = 1
  for (let step = 0; step < 32; step += 1) {
    const middle = (low + high) / 2
    if (luminance(atLightness(middle, c, hue)) < NIGHT_FIELD_LUMINANCE) low = middle
    else high = middle
  }
  return toHex(atLightness(high, c, hue))
}

/** The hue at `luminance` with its chroma held to `limit`: the calm and deep tones of a study's family. */
function toneOf(hex: string, target: number, limit: (chroma: number) => number): string {
  const [, chroma, hue] = toOklch(parseHex(hex))
  const c = limit(chroma)
  let low = 0
  let high = 1
  for (let step = 0; step < 32; step += 1) {
    const middle = (low + high) / 2
    if (luminance(atLightness(middle, c, hue)) < target) low = middle
    else high = middle
  }
  return toHex(atLightness(high, c, hue))
}

/** A study colour's wash: its hue, pale and quiet, for the surfaces people read and write on. */
export function washOf(hex: string): string {
  return toneOf(hex, WASH_LUMINANCE, (chroma) => Math.min(chroma * 0.4, 0.06))
}

/**
 * A study colour's deep tone: its hue near black, the quote's colour on a
 * light field, dark enough for `TYPE_CONTRAST` against it. On a dark field
 * the quote is the wash, and the deep tone is `DEEP_LUMINANCE`.
 */
export function deepOf(hex: string): string {
  const reach = (luminance(parseHex(hex)) + 0.05) / (TYPE_CONTRAST + 0.1) - 0.05
  const target = typeOn(hex) === 'ink' ? Math.min(DEEP_LUMINANCE, reach) : DEEP_LUMINANCE
  return toneOf(hex, target, (chroma) => Math.min(chroma * 0.75, 0.14))
}

/**
 * The quote's colour on a study's field: the deep tone on a light field; on a
 * dark one the wash, lightened as far as `TYPE_CONTRAST` against the field needs.
 */
export function quoteOn(hex: string): string {
  if (typeOn(hex) === 'ink') return deepOf(hex)
  const reach = (TYPE_CONTRAST + 0.1) * (luminance(parseHex(hex)) + 0.05) - 0.05
  return toneOf(hex, Math.min(1, Math.max(WASH_LUMINANCE, reach)), (chroma) => Math.min(chroma * 0.4, 0.06))
}

/** Ink or paper, whichever reads better as type on this colour. */
export function typeOn(hex: string): 'ink' | 'paper' {
  const ground = parseHex(hex)
  return contrast(INK, ground) >= contrast(PAPER, ground) ? 'ink' : 'paper'
}

/**
 * Any colour, made into one a study can stand on: if neither ink nor paper
 * reaches `TYPE_CONTRAST` on it, it is deepened along its own hue until
 * paper does. A colour a researcher picks goes through here, so no pick can
 * fail the rule.
 */
export function groundFrom(hex: string): { ground: string; type: 'ink' | 'paper'; mark: string } {
  let rgb = parseHex(hex)
  if (Math.max(contrast(INK, rgb), contrast(PAPER, rgb)) < TYPE_CONTRAST) {
    // 1.05 / (L + 0.05) = TYPE_CONTRAST, less a hair for rounding to whole channels.
    rgb = atLuminance(rgb, 1.05 / (TYPE_CONTRAST + 0.12) - 0.05)
  }
  const ground = toHex(rgb)
  return { ground, type: typeOn(ground), mark: markOf(ground) }
}
