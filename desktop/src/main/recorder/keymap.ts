import { UiohookKey } from 'uiohook-napi'

type Entry = { key: string; plain?: string; shifted?: string }

const table = new Map<number, Entry>()

for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  table.set(UiohookKey[letter as 'A'], { key: letter, plain: letter.toLowerCase(), shifted: letter })
}
;[...')!@#$%^&*('].forEach((symbol, n) => {
  table.set(UiohookKey[n as 0], { key: String(n), plain: String(n), shifted: symbol })
  const pad = UiohookKey[`Numpad${n}` as 'Numpad0']
  table.set(pad, { key: String(n), plain: String(n), shifted: String(n) })
})
for (let n = 1; n <= 24; n++) table.set(UiohookKey[`F${n}` as 'F1'], { key: `F${n}` })

const named: Array<[number, Entry]> = [
  [UiohookKey.Space, { key: 'Space', plain: ' ', shifted: ' ' }],
  [UiohookKey.Enter, { key: 'Enter' }],
  [UiohookKey.NumpadEnter, { key: 'Enter' }],
  [UiohookKey.Tab, { key: 'Tab' }],
  [UiohookKey.Escape, { key: 'Escape' }],
  [UiohookKey.Backspace, { key: 'Backspace' }],
  [UiohookKey.Delete, { key: 'Delete' }],
  [UiohookKey.Insert, { key: 'Insert' }],
  [UiohookKey.Home, { key: 'Home' }],
  [UiohookKey.End, { key: 'End' }],
  [UiohookKey.PageUp, { key: 'PageUp' }],
  [UiohookKey.PageDown, { key: 'PageDown' }],
  [UiohookKey.ArrowUp, { key: 'ArrowUp' }],
  [UiohookKey.ArrowDown, { key: 'ArrowDown' }],
  [UiohookKey.ArrowLeft, { key: 'ArrowLeft' }],
  [UiohookKey.ArrowRight, { key: 'ArrowRight' }],
  [UiohookKey.Semicolon, { key: ';', plain: ';', shifted: ':' }],
  [UiohookKey.Equal, { key: '=', plain: '=', shifted: '+' }],
  [UiohookKey.Comma, { key: ',', plain: ',', shifted: '<' }],
  [UiohookKey.Minus, { key: '-', plain: '-', shifted: '_' }],
  [UiohookKey.Period, { key: '.', plain: '.', shifted: '>' }],
  [UiohookKey.Slash, { key: '/', plain: '/', shifted: '?' }],
  [UiohookKey.Backquote, { key: '`', plain: '`', shifted: '~' }],
  [UiohookKey.BracketLeft, { key: '[', plain: '[', shifted: '{' }],
  [UiohookKey.Backslash, { key: '\\', plain: '\\', shifted: '|' }],
  [UiohookKey.BracketRight, { key: ']', plain: ']', shifted: '}' }],
  [UiohookKey.Quote, { key: "'", plain: "'", shifted: '"' }],
  [UiohookKey.NumpadAdd, { key: '+', plain: '+', shifted: '+' }],
  [UiohookKey.NumpadSubtract, { key: '-', plain: '-', shifted: '-' }],
  [UiohookKey.NumpadMultiply, { key: '*', plain: '*', shifted: '*' }],
  [UiohookKey.NumpadDivide, { key: '/', plain: '/', shifted: '/' }],
  [UiohookKey.NumpadDecimal, { key: '.', plain: '.', shifted: '.' }]
]
for (const [code, entry] of named) table.set(code, entry)

/**
 * The hook reports physical keys, so this assumes a US layout for symbols.
 * Modifier keys are left out on purpose: they only matter next to another key.
 */
export function lookupKey(code: number): Entry | null {
  return table.get(code) ?? null
}
