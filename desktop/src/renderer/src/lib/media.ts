import { ALL_FORMATS, CustomSource, Input } from 'mediabunny'

export const mediaUrl = (id: string, file: string): string => `http://media.localhost/${id}/${encodeURIComponent(file)}`

/** Reads a recorded file piece by piece, so an hour of video never has to fit in memory. */
export function openMedia(url: string): Input {
  const read = (start: number, end: number): Promise<Response> => fetch(url, { headers: { range: `bytes=${start}-${end - 1}` } })
  return new Input({
    formats: ALL_FORMATS,
    source: new CustomSource({
      getSize: async () => Number((await read(0, 1)).headers.get('content-range')?.split('/')[1]),
      read: async (start, end) => new Uint8Array(await (await read(start, end)).arrayBuffer()),
      prefetchProfile: 'fileSystem'
    })
  })
}
