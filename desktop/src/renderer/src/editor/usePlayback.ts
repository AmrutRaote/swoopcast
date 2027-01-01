import { useEffect, useRef, type RefObject } from 'react'
import type { Clip, Project } from '@shared/types'
import type { Compositor } from '@/engine/compositor'
import { clipLength, locate } from '@/engine/timeline'
import { useEditor } from './store'

const DRIFT = 0.12
const SEAMLESS = 0.05

export interface MediaRefs {
  screen: RefObject<HTMLVideoElement | null>
  camera: RefObject<HTMLVideoElement | null>
  mic: RefObject<HTMLAudioElement | null>
  system: RefObject<HTMLAudioElement | null>
  canvas: RefObject<HTMLCanvasElement | null>
}

/**
 * Plays the edit live. The screen video is the master clock; everything else
 * follows it and is only nudged when it drifts, since each nudge is audible.
 */
export function usePlayback(
  project: Project,
  compositor: Compositor | null,
  refs: MediaRefs,
  canvasSize: { width: number; height: number }
): void {
  const latest = useRef({ project, compositor })
  latest.current = { project, compositor }
  const redraw = useRef<() => void>(() => undefined)

  useEffect(() => {
    const screen = refs.screen.current!
    const followers = [
      { el: refs.camera.current, offset: project.media.camera?.offset ?? 0, level: () => 0 },
      { el: refs.mic.current, offset: project.media.mic?.offset ?? 0, level: () => latest.current.project.edit!.look.audio.mic },
      { el: refs.system.current, offset: project.media.system?.offset ?? 0, level: () => latest.current.project.edit!.look.audio.system }
    ].filter((f) => f.el !== null) as Array<{ el: HTMLMediaElement; offset: number; level: () => number }>

    // Levels go up to 200%, which an element's own volume can't do.
    const audio = new AudioContext()
    const gains = followers.map(({ el }) => {
      if (el instanceof HTMLVideoElement) return null
      const gain = new GainNode(audio)
      audio.createMediaElementSource(el).connect(gain).connect(audio.destination)
      return gain
    })

    let index = 0
    let written = -1
    let wasPlaying = false
    let dirty = true
    let wanted: number | null = null
    let frame = 0

    const clips = (): Clip[] => latest.current.project.edit!.clips
    const startOf = (i: number): number => clips().slice(0, i).reduce((sum, c) => sum + clipLength(c), 0)

    // Asking for a new position while a seek is under way restarts it, and fast
    // scrubbing would then never show a frame. Queue only the newest request.
    const seekTo = (source: number): void => {
      const target = Math.min(source, Math.max(0, project.media.screen.duration - 0.02))
      if (screen.seeking) wanted = target
      else if (Math.abs(screen.currentTime - target) > 0.004) screen.currentTime = target
    }

    const follow = (source: number, clip: Clip, playing: boolean): void => {
      followers.forEach(({ el, offset, level }, i) => {
        const target = source - offset
        const gain = gains[i]
        if (gain) gain.gain.value = clip.muted ? 0 : level()
        const inside = target >= 0 && target < (Number.isFinite(el.duration) ? el.duration : Infinity)
        if (!playing || !inside) {
          if (!el.paused) el.pause()
          if (!playing && inside && !el.seeking && Math.abs(el.currentTime - target) > 0.02) el.currentTime = target
          return
        }
        if (el.playbackRate !== clip.speed) el.playbackRate = clip.speed
        if (Math.abs(el.currentTime - target) > DRIFT * Math.max(1, clip.speed) && !el.seeking) el.currentTime = target
        if (el.paused) void el.play().catch(() => undefined)
      })
    }

    const paint = (output: number): void => {
      const canvas = refs.canvas.current
      const ctx = canvas?.getContext('2d', { alpha: false })
      if (!canvas || !ctx || !latest.current.compositor || canvas.width === 0) return
      const camera = refs.camera.current
      latest.current.compositor.draw(ctx, canvas.width, canvas.height, {
        output,
        screen: screen.readyState >= 2 ? screen : null,
        camera: camera && camera.readyState >= 2 ? camera : null
      })
    }

    const tick = (): void => {
      frame = requestAnimationFrame(tick)
      const store = useEditor.getState()
      const list = clips()
      const moved = store.playhead !== written

      if (!store.playing) {
        if (wasPlaying) {
          screen.pause()
          wasPlaying = false
        }
        if (!moved && !dirty) return
        const at = locate(list, store.playhead)
        if (!at) return
        seekTo(at.source)
        follow(at.source, at.clip, false)
        written = store.playhead
        dirty = false
        paint(store.playhead)
        return
      }

      if (!wasPlaying || moved) {
        const at = locate(list, store.playhead)
        if (!at) return
        index = at.index
        seekTo(at.source)
        screen.playbackRate = at.clip.speed
        void audio.resume()
        void screen.play().catch(() => undefined)
        wasPlaying = true
        written = store.playhead
        return
      }
      if (screen.seeking) return

      let clip = list[index]
      if (!clip) return store.play(false)
      if (screen.currentTime >= clip.end - 0.008 || screen.ended) {
        const next = list[index + 1]
        if (!next) {
          store.seek(startOf(list.length))
          written = useEditor.getState().playhead
          store.play(false)
          return
        }
        index++
        clip = next
        if (Math.abs(next.start - screen.currentTime) > SEAMLESS) {
          seekTo(next.start)
          if (screen.paused) void screen.play().catch(() => undefined)
        }
      }
      if (screen.playbackRate !== clip.speed) screen.playbackRate = clip.speed
      const source = Math.min(Math.max(screen.currentTime, clip.start), clip.end)
      const output = startOf(index) + (source - clip.start) / clip.speed
      follow(source, clip, true)
      store.seek(output)
      written = useEditor.getState().playhead
      paint(written)
    }

    const settle = (): void => {
      if (wanted !== null) {
        const target = wanted
        wanted = null
        screen.currentTime = target
      }
      dirty = true
    }
    const touch = (): void => void (dirty = true)
    redraw.current = touch
    const watched = [screen, refs.camera.current].filter((el) => el !== null)
    screen.addEventListener('seeked', settle)
    for (const el of watched) {
      el.addEventListener('loadeddata', touch)
      if (el !== screen) el.addEventListener('seeked', touch)
    }
    frame = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(frame)
      screen.removeEventListener('seeked', settle)
      for (const el of watched) {
        el.removeEventListener('loadeddata', touch)
        el.removeEventListener('seeked', touch)
      }
      void audio.close()
    }
    // Media files never change within a project. Edits are read through `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  // Resizing a canvas wipes it, so a paused preview needs a repaint then too.
  useEffect(() => redraw.current(), [compositor, canvasSize.width, canvasSize.height])
}
