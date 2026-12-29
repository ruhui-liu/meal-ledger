import type { Ledger, Operation } from '../types'

export const together = import.meta.env.MODE === 'together'
export interface Actor {
  id: string
  role: 'owner' | 'member'
  memberId: string
  name: string
}
export interface SharedSnapshot {
  rev: number
  data: Ledger
  editable: string[]
}
export interface EditRequest {
  baseRev: number
  requestId: string
  op: Operation
  message: string
}
export interface UndoRequest {
  rev: number
  requestId: string
}
export interface LoginInfo extends Actor {
  email: string
}

export interface SessionInfo {
  signedIn: boolean
  email?: string
  account: LoginInfo | null
  waiting?: { name: string; expires: number; id: string }
}

export type InviteInfo = { id: string; memberId: string; expires: number; email?: string | null }
export type InviteSecret = InviteInfo & { token: string }
export type InvitePreview = { memberName?: string; expires: number }
export type AccessList = {
  groupAvailable?: boolean
  accounts: (LoginInfo & { joined: number })[]
  invites: InviteInfo[]
  requests: { id: string; email: string; name: string; submitted: number; expires: number }[]
}
