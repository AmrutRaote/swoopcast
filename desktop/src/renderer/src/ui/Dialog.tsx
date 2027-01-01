import { X } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { IconButton } from './controls'

/** The native dialog element brings focus trapping, Escape and the top layer with it. */
export function Dialog({
  title,
  onClose,
  locked = false,
  children
}: {
  title: string
  onClose: () => void
  /** Keeps Escape and the backdrop from closing it while something is running. */
  locked?: boolean
  children: ReactNode
}): ReactNode {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) onClose()
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current && !locked) onClose()
      }}
      className="m-auto max-h-[92dvh] w-[min(34rem,calc(100vw-1.5rem))] overflow-hidden rounded-lg bg-paper text-ink shadow-2xl backdrop:bg-night/55"
    >
      <div className="flex max-h-[92dvh] flex-col">
        <header className="flex items-center justify-between border-b border-rule py-2 pr-2 pl-4 sm:pl-6">
          <h2 className="text-base font-semibold">{title}</h2>
          <IconButton label="Close" onClick={onClose} disabled={locked}>
            <X size={18} />
          </IconButton>
        </header>
        <div className="overflow-y-auto p-4 sm:p-6">{children}</div>
      </div>
    </dialog>
  )
}
