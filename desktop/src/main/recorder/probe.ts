import { FilePathSource, Input, MATROSKA } from 'mediabunny'

/** Trust the file over what we asked for: windows get cropped to even sizes and timers drift. */
export async function probeVideo(path: string): Promise<{ width: number; height: number; duration: number }> {
  using input = new Input({ source: new FilePathSource(path), formats: [MATROSKA] })
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('The recording has no video in it.')
  const duration = await track.computeDuration()
  return { width: await track.getDisplayWidth(), height: await track.getDisplayHeight(), duration }
}
