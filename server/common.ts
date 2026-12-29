import type { D1Database, R2Bucket } from '@cloudflare/workers-types'
export type { Actor } from '../src/together/contract'
export interface Env {
  DB: D1Database
  BUCKET: R2Bucket
  SETUP_KEY?: string
  GROUP_QR_KEY?: string
  ASSETS?: { fetch(request: Request): Promise<Response> }
}
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = 'request',
  ) {
    super(message)
  }
}
export function fail(status: number, message: string, code?: string): never {
  throw new HttpError(status, message, code)
}
