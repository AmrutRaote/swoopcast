import { create } from 'zustand'
import type { EditState, InputLog, Look, Project } from '@shared/types'
import { cutRange, outputDuration, splitAt } from '@/engine/timeline'

const HISTORY = 200
const COALESCE_MS = 900

export type Selection = { kind: 'clip' | 'zoom'; id: string } | null

interface EditorState {
  project: Project | null
  events: InputLog | null
  past: EditState[]
  future: EditState[]
  playhead: number
  playing: boolean
  selection: Selection

  open(project: Project, events: InputLog): void
  close(): void
  rename(title: string): void
  setShareUrl(url: string): void
  /** Changes sharing a `group` within a moment of each other undo as one, so a slider drag is one step. */
  change(update: (edit: EditState) => EditState, group?: string): void
  look(patch: (look: Look) => Look, group?: string): void
  undo(): void
  redo(): void
  seek(time: number): void
  play(playing: boolean): void
  select(selection: Selection): void
  split(): void
  removeSelection(): void
}

let lastGroup = ''
let lastAt = 0

export const useEditor = create<EditorState>()((set, get) => {
  const apply = (edit: EditState, patch: Partial<EditorState>): void =>
    set((s) => ({
      project: s.project && { ...s.project, edit },
      playhead: Math.min(s.playhead, outputDuration(edit.clips)),
      ...patch
    }))

  return {
    project: null,
    events: null,
    past: [],
    future: [],
    playhead: 0,
    playing: false,
    selection: null,

    open: (project, events) => {
      lastGroup = ''
      set({ project, events, past: [], future: [], playhead: 0, playing: false, selection: null })
    },
    close: () => set({ project: null, events: null, playing: false }),
    rename: (title) => set((s) => ({ project: s.project && { ...s.project, title } })),
    setShareUrl: (shareUrl) => set((s) => ({ project: s.project && { ...s.project, shareUrl } })),

    change: (update, group = '') => {
      const { project, past } = get()
      if (!project?.edit) return
      const next = update(project.edit)
      if (next === project.edit) return
      const joined = group !== '' && group === lastGroup && Date.now() - lastAt < COALESCE_MS
      lastGroup = group
      lastAt = Date.now()
      apply(next, { past: joined ? past : [...past, project.edit].slice(-HISTORY), future: [] })
    },
    look: (patch, group) => get().change((edit) => ({ ...edit, look: patch(edit.look) }), group),

    undo: () => {
      const { project, past, future } = get()
      const previous = past.at(-1)
      if (!previous || !project?.edit) return
      lastGroup = ''
      apply(previous, { past: past.slice(0, -1), future: [project.edit, ...future], selection: null })
    },
    redo: () => {
      const { project, past, future } = get()
      const next = future[0]
      if (!next || !project?.edit) return
      lastGroup = ''
      apply(next, { past: [...past, project.edit], future: future.slice(1), selection: null })
    },

    seek: (time) =>
      set((s) => ({ playhead: Math.min(Math.max(time, 0), s.project?.edit ? outputDuration(s.project.edit.clips) : 0) })),
    play: (playing) => set({ playing }),
    select: (selection) => set({ selection }),

    split: () => {
      const { playhead, change } = get()
      change((edit) => {
        const clips = splitAt(edit.clips, playhead)
        return clips === edit.clips ? edit : { ...edit, clips }
      })
    },
    removeSelection: () => {
      const { selection, change, project } = get()
      if (!selection || !project?.edit) return
      if (selection.kind === 'clip' && project.edit.clips.length === 1) return
      change((edit) =>
        selection.kind === 'clip'
          ? { ...edit, clips: edit.clips.filter((c) => c.id !== selection.id) }
          : { ...edit, zooms: edit.zooms.filter((z) => z.id !== selection.id) }
      )
      set({ selection: null })
    }
  }
})

/** Cuts everything before or after the playhead. */
export function trimToPlayhead(side: 'before' | 'after'): void {
  const { playhead, change, seek } = useEditor.getState()
  change((edit) => ({
    ...edit,
    clips: side === 'before' ? cutRange(edit.clips, 0, playhead) : cutRange(edit.clips, playhead, outputDuration(edit.clips))
  }))
  if (side === 'before') seek(0)
}
