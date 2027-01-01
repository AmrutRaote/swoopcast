import { useEffect, useState, type ReactNode } from 'react'
import { Editor } from './editor/Editor'
import { SettingsDialog } from './studio/SettingsDialog'
import { Studio } from './studio/Studio'

export function App(): ReactNode {
  const [projectId, setProjectId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const offSaved = window.swoop.onRecordingSaved((id) => {
      setError(null)
      setProjectId(id)
    })
    const offState = window.swoop.onRecorderState((s) => s.phase === 'idle' && setError(s.error))
    return () => {
      offSaved()
      offState()
    }
  }, [])

  const openSettings = (): void => setSettingsOpen(true)
  return (
    <>
      {projectId ? (
        <Editor key={projectId} projectId={projectId} onExit={() => setProjectId(null)} onOpenSettings={openSettings} />
      ) : (
        <Studio key={error} error={error} onOpen={setProjectId} onOpenSettings={openSettings} />
      )}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </>
  )
}
