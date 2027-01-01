import { useId, type ButtonHTMLAttributes, type ReactNode } from 'react'

type Tone = 'plain' | 'solid' | 'record' | 'quiet'

const TONES: Record<Tone, string> = {
  plain: 'border border-rule bg-paper hover:border-soft',
  solid: 'bg-ink text-paper hover:bg-[#2a3c5c]',
  record: 'bg-rec text-white hover:bg-rec-deep',
  quiet: 'hover:bg-ink/8'
}

export function Button({
  tone = 'plain',
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone }): ReactNode {
  return (
    <button
      type="button"
      className={`inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-md px-3.5 font-medium whitespace-nowrap transition-colors disabled:opacity-40 ${TONES[tone]} ${className}`}
      {...rest}
    />
  )
}

export function IconButton({
  label,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }): ReactNode {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-9 shrink-0 place-items-center rounded-md transition-colors hover:bg-ink/8 disabled:opacity-35 ${className}`}
      {...rest}
    />
  )
}

export function Slider({
  label,
  value,
  min = 0,
  max = 1,
  step = 0.01,
  format = (v) => `${Math.round(v * 100)}%`,
  onChange
}: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  format?: (value: number) => string
  onChange: (value: number) => void
}): ReactNode {
  const id = useId()
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id} className="text-soft tabular-nums">
        {format(value)}
      </output>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties}
        className="col-span-2"
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  )
}

export function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange
}: {
  label: string
  hint?: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}): ReactNode {
  return (
    <label className={`flex items-start justify-between gap-4 ${disabled ? 'opacity-45' : 'cursor-pointer'}`}>
      <span>
        {label}
        {hint && <span className="mt-0.5 block text-xs leading-snug text-soft">{hint}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden
        className="relative mt-0.5 h-5 w-9 shrink-0 rounded-full bg-[#a9b6c2] transition-colors peer-checked:bg-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-lens after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-paper after:transition-transform peer-checked:after:translate-x-4"
      />
    </label>
  )
}

export function Choices<T extends string | number>({
  label,
  hideLabel,
  value,
  options,
  onChange
}: {
  label: string
  hideLabel?: boolean
  value: T
  options: ReadonlyArray<{ value: T; label: ReactNode; title?: string }>
  onChange: (value: T) => void
}): ReactNode {
  const id = useId()
  return (
    <div role="radiogroup" aria-labelledby={id}>
      <div id={id} className={hideLabel ? 'sr-only' : 'mb-1.5'}>
        {label}
      </div>
      <div className="flex flex-wrap gap-1">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={`min-h-8 flex-1 rounded border px-2.5 whitespace-nowrap transition-colors ${
              o.value === value ? 'border-ink bg-ink text-paper' : 'border-rule bg-paper hover:border-soft'
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

const INKS = ['#16202e', '#ffffff', '#2f6bff', '#f4b540', '#d92f3a', '#2f8f6b', '#8a4fd8']

export function ColorPicker({
  label,
  value,
  colors = INKS,
  onChange
}: {
  label: string
  value: string
  colors?: string[]
  onChange: (value: string) => void
}): ReactNode {
  const custom = !colors.includes(value)
  return (
    <div>
      <div className="mb-1.5">{label}</div>
      <div className="flex flex-wrap items-center gap-2">
        {colors.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`${label} ${c}`}
            aria-pressed={c === value}
            onClick={() => onChange(c)}
            style={{ background: c }}
            className={`size-7 rounded-full border border-ink/25 ${c === value ? 'ring-2 ring-ink ring-offset-2 ring-offset-paper' : ''}`}
          />
        ))}
        <label
          title="Pick any colour"
          style={{ background: custom ? value : 'conic-gradient(#d92f3a,#f4b540,#2f8f6b,#2f6bff,#8a4fd8,#d92f3a)' }}
          className={`size-7 cursor-pointer overflow-hidden rounded-full border border-ink/25 focus-within:ring-2 focus-within:ring-lens ${custom ? 'ring-2 ring-ink ring-offset-2 ring-offset-paper' : ''}`}
        >
          <span className="sr-only">{label}, custom colour</span>
          <input type="color" className="opacity-0" value={value} onChange={(e) => onChange(e.target.value)} />
        </label>
      </div>
    </div>
  )
}
