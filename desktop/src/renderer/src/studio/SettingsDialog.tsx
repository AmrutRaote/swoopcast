import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Settings } from '@shared/types'
import { useEditor } from '@/editor/store'
import { readableError } from '@/lib/format'
import { Button } from '@/ui/controls'
import { Dialog } from '@/ui/Dialog'

/** Turns a key event into a shortcut like `Control+Alt+S`, or null until it's a full combination. */
function accelerator(e: KeyboardEvent): string | null {
  const code = e.code
  const key = /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : /^F\d{1,2}$/.test(code) ? code : null
  if (!key) return null
  // Shift doesn't count, or typing a capital letter would stop the recording.
  const enough = e.ctrlKey || e.metaKey || e.altKey || /^F\d/.test(key)
  const mods = [e.ctrlKey && 'Control', e.metaKey && 'Super', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean)
  return enough ? [...mods, key].join('+') : null
}

export function SettingsDialog({ onClose }: { onClose: () => void }): ReactNode {
  const look = useEditor((s) => s.project?.edit?.look)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [shortcut, setShortcut] = useState('')
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null)

  useEffect(() => {
    void window.swoop.settings().then((s) => {
      setSettings(s)
      setUrl(s.shareServerUrl)
      setShortcut(s.stopShortcut)
    })
  }, [])
  if (!settings) return null

  const save = async (): Promise<void> => {
    if (url.trim() && !/^(https:\/\/|http:\/\/localhost(:\d+)?(\/|$))/.test(url.trim())) {
      return setMessage({ text: 'The server address has to start with https://', bad: true })
    }
    try {
      await window.swoop.updateSettings({
        shareServerUrl: url.trim(),
        ...(shortcut !== settings.stopShortcut && { stopShortcut: shortcut }),
        ...(token && { shareToken: token.trim() })
      })
      onClose()
    } catch (e) {
      setMessage({ text: readableError(e), bad: true })
    }
  }

  const field = 'h-10 w-full rounded-md border border-rule bg-field px-3 select-text'
  return (
    <Dialog title="Settings" onClose={onClose}>
      <div className="grid gap-6">
        <label className="grid gap-1.5">
          Stop shortcut
          <input
            className={field}
            value={shortcut.replaceAll('+', ' + ')}
            readOnly
            onKeyDown={(e) => {
              if (e.key === 'Tab' || e.key === 'Escape') return
              e.preventDefault()
              const next = accelerator(e)
              if (next) setShortcut(next)
            }}
          />
          <span className="text-xs text-soft">Click the box and press the keys you want.</span>
        </label>

        <fieldset className="grid gap-3 border-t border-rule pt-5">
          <legend className="float-left mb-1 w-full font-semibold">Share links</legend>
          <p className="leading-relaxed text-soft">Links are hosted on your own share server. The README in the share-server folder shows how to set one up.</p>
          <label className="grid gap-1.5">
            Server address
            <input className={field} value={url} placeholder="https://share.example.com" onChange={(e) => setUrl(e.target.value)} />
          </label>
          <label className="grid gap-1.5">
            Access token
            <input className={field} type="password" value={token} placeholder={settings.hasShareToken ? 'Saved. Type to replace it.' : ''} onChange={(e) => setToken(e.target.value)} />
          </label>
        </fieldset>

        {look && (
          <div className="grid gap-2 border-t border-rule pt-5">
            <p className="font-semibold">Look for new recordings</p>
            <Button
              className="justify-self-start"
              onClick={async () => {
                await window.swoop.updateSettings({ defaultLook: look })
                setMessage({ text: 'New recordings will start with this look.', bad: false })
              }}
            >
              Use this project’s look
            </Button>
          </div>
        )}

        {message && <p role="status" className={`rounded px-3 py-2 ${message.bad ? 'bg-rec/10 text-alert' : 'bg-lens/10'}`}>{message.text}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="solid" onClick={save}>Save settings</Button>
        </div>
      </div>
    </Dialog>
  )
}
