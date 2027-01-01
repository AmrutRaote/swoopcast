import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { app } from 'electron'
import type { InputLog, Project, ProjectSummary } from '@shared/types'
import { writeJson } from './settings'

const ID = /^[a-z0-9-]{8,64}$/
const FILE = /^[a-z0-9][a-z0-9.-]{0,80}$/i

const root = (): string => join(app.getPath('userData'), 'projects')

/** Ids and names arrive from the renderer and end up in paths, so nothing unchecked gets through. */
export function projectDir(id: string): string {
  if (!ID.test(id)) throw new Error('Invalid project id')
  return join(root(), id)
}

export function projectFile(id: string, name: string): string {
  if (!FILE.test(name) || name.includes('..')) throw new Error('Invalid file name')
  return join(projectDir(id), name)
}

export async function createProjectDir(id: string): Promise<string> {
  const dir = projectDir(id)
  await mkdir(dir, { recursive: true })
  return dir
}

export async function writeProject(project: Project): Promise<void> {
  await writeJson(projectFile(project.id, 'project.json'), project)
}

export async function writeEvents(id: string, events: InputLog): Promise<void> {
  await writeJson(projectFile(id, 'events.json'), events)
}

export async function readProject(id: string): Promise<Project> {
  return JSON.parse(await readFile(projectFile(id, 'project.json'), 'utf8')) as Project
}

export async function loadProject(id: string): Promise<{ project: Project; events: InputLog }> {
  const [project, events] = await Promise.all([
    readProject(id),
    readFile(projectFile(id, 'events.json'), 'utf8').then((raw) => JSON.parse(raw) as InputLog)
  ])
  return { project, events }
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const ids = await readdir(root()).catch(() => [] as string[])
  const found = await Promise.all(
    ids
      .filter((id) => ID.test(id))
      .map(async (id): Promise<ProjectSummary | null> => {
        try {
          const project = await readProject(id)
          const dir = projectDir(id)
          const files = await readdir(dir)
          const sizes = await Promise.all(files.map(async (f) => (await stat(join(dir, f))).size))
          return {
            id,
            title: project.title,
            createdAt: project.createdAt,
            duration: project.media.screen.duration,
            hasThumbnail: files.includes('thumbnail.jpg'),
            sizeBytes: sizes.reduce((sum, n) => sum + n, 0),
            shareUrl: project.shareUrl
          }
        } catch {
          return null
        }
      })
  )
  return found.filter((p) => p !== null).sort((a, b) => b.createdAt - a.createdAt)
}

export async function deleteProject(id: string): Promise<void> {
  await rm(projectDir(id), { recursive: true, force: true })
}

export async function saveThumbnail(id: string, jpeg: Uint8Array): Promise<void> {
  await writeFile(projectFile(id, 'thumbnail.jpg'), jpeg)
}

export async function importBackground(id: string, from: string): Promise<string> {
  // A fresh name each time sidesteps the image cache when the picture is swapped.
  const name = `background-${Date.now()}${extname(from).toLowerCase()}`
  await copyFile(from, projectFile(id, name))
  return name
}
