import { cn } from '@/lib/cn'

export interface QuoteMarkProps {
  /** open: the tool's mark and every study's. close: an interview whose words were kept. */
  side?: 'open' | 'close'
  /**
   * sans / serif: in a line of that face, standing on its baseline, as tall as its capitals.
   * hang: before a study's name in serif, hung in the margin from 1280 px, where the margin holds it.
   * field: inside a field a participant answers in, before the first line.
   * block: standing alone, as tall as the font size the caller sets; the box is the ink.
   */
  size?: 'sans' | 'serif' | 'hang' | 'field' | 'block'
  className?: string
}

// The quote is drawn, not set: Source Serif 4's opening quote at weight 800,
// its outline trimmed to the ink and cut from the surface's `--quote` colour
// as a mask, so every space around it is exact and it is no image. Inline, it
// stands on the baseline (as an empty inline block does) and is as tall as
// the capitals beside it: 0.723 em in Public Sans, 0.67 em in Source Serif 4.
// It is 1.3 times as wide as it is tall.
const SIZE_CLASS: Record<NonNullable<QuoteMarkProps['size']>, string> = {
  sans: 'inline-block h-[0.723em] w-[0.94em] mr-[0.22em]',
  serif: 'inline-block h-[0.67em] w-[0.871em] mr-[0.24em]',
  hang: 'inline-block h-[0.67em] w-[0.871em] mr-[0.24em] xl:-ml-[1.111em]',
  field: 'pointer-events-none absolute left-3 top-[0.7rem] h-[1.05rem] w-[1.365rem]',
  block: 'block h-[1em] w-[1.3em] text-[3rem]',
}

const OUTLINE = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' viewBox='35.5 -729.1 423.5 325.7'><path transform='scale(1 -1)' d='M125.49609375 403.48974609375Q102.6640625 403.48974609375 86.029052734375 411.124755859375Q69.39404296875 418.759765625 56.68603515625 428.90576171875Q45.7080078125 448.32177734375 40.64599609375 471.091796875Q35.583984375 493.86181640625 35.583984375 516.27783203125Q35.583984375 569.52587890625 55.64599609375 610.14990234375Q75.7080078125 650.77392578125 112.405029296875 680.408935546875Q149.10205078125 710.0439453125 197.3720703125 729.0439453125L218.35009765625 681.3798828125Q188.6201171875 668.35791015625 165.76611328125 651.7119140625Q142.912109375 635.06591796875 127.069091796875 612.7119140625Q111.22607421875 590.35791015625 101.81005859375 559.64990234375L97.51806640625 599.8759765625L142.76611328125 572.18994140625Q182.576171875 563.48193359375 199.34619140625 541.64990234375Q216.1162109375 519.81787109375 216.1162109375 489.98583984375Q216.1162109375 453.44580078125 190.149169921875 428.4677734375Q164.18212890625 403.48974609375 125.49609375 403.48974609375ZM366.1162109375 403.48974609375Q343.2841796875 403.48974609375 326.649169921875 411.124755859375Q310.01416015625 418.759765625 297.30615234375 428.90576171875Q286.328125 448.32177734375 281.26611328125 471.091796875Q276.2041015625 493.86181640625 276.2041015625 516.27783203125Q276.2041015625 569.52587890625 296.26611328125 610.14990234375Q316.328125 650.77392578125 353.025146484375 680.408935546875Q389.72216796875 710.0439453125 437.9921875 729.0439453125L458.97021484375 681.3798828125Q429.240234375 668.35791015625 406.38623046875 651.7119140625Q383.5322265625 635.06591796875 367.689208984375 612.7119140625Q351.84619140625 590.35791015625 342.43017578125 559.64990234375L338.13818359375 599.8759765625L383.38623046875 572.18994140625Q423.1962890625 563.48193359375 439.96630859375 541.64990234375Q456.736328125 519.81787109375 456.736328125 489.98583984375Q456.736328125 453.44580078125 430.769287109375 428.4677734375Q404.80224609375 403.48974609375 366.1162109375 403.48974609375Z'/></svg>`,
)}")`
// The box has the outline's proportions, so the outline fills it exactly.
const MASK = {
  maskImage: OUTLINE, maskSize: '100% 100%', maskRepeat: 'no-repeat',
  WebkitMaskImage: OUTLINE, WebkitMaskSize: '100% 100%', WebkitMaskRepeat: 'no-repeat',
} as const

/**
 * The open quote: the tool's mark and every study's. Colour belongs to people:
 * it takes `--quote`, which each surface sets so the quote reads on it (the
 * study's marking ink on the sheet, its deep tone on a light block or a wash,
 * its wash lightened on a dark block, the tool's ink on its own dark block).
 * The tool's own quote never closes; an interview's does, when its
 * words are kept.
 */
export function QuoteMark({ side = 'open', size = 'serif', className }: QuoteMarkProps) {
  return (
    <span
      aria-hidden="true"
      style={MASK}
      className={cn(
        'shrink-0 select-none bg-[rgb(var(--quote))] forced-colors:bg-[CanvasText] print:[print-color-adjust:exact]',
        side === 'close' && 'rotate-180',
        SIZE_CLASS[size],
        className,
      )}
    />
  )
}
