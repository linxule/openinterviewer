export interface CodeProps {
  label: string
  /** A label the model proposed that the codebook does not hold: the model's word, until a person adds it. */
  proposed?: boolean
}

/**
 * A code is a name: sans, semibold, no colour and no box. A proposed label is
 * the model's and reads quieter, with the word "proposed".
 */
export function Code({ label, proposed = false }: CodeProps) {
  return proposed ? (
    <span className="font-sans font-medium text-ink-500">
      {label}
      <span className="font-normal"> · proposed</span>
    </span>
  ) : (
    <span className="font-sans font-semibold text-ink-900">{label}</span>
  )
}
