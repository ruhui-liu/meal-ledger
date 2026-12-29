import { run } from './engine'
import type { Line } from './geometry'

export type Reply =
  | { type: 'progress'; fraction: number; status: string }
  | { type: 'result'; lines: Line[] }
  | { type: 'failure' }

self.onmessage = async (event: MessageEvent<{ image: ImageData; base: string }>) => {
  const { image, base } = event.data
  const reply = (message: Reply) => self.postMessage(message)
  try {
    const lines = await run(image, base, (fraction, status) =>
      reply({ type: 'progress', fraction, status }),
    )
    reply({ type: 'result', lines })
  } catch {
    reply({ type: 'failure' })
  }
}
