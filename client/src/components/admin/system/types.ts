import { req } from '../../../api'

export type FileKind = 'photos' | 'voice' | 'avatars' | 'groupPhotos' | 'emoji' | 'other'

export const KIND_LABEL: Record<FileKind, string> = {
  photos: 'Photos', voice: 'Voice notes', avatars: 'Avatars', groupPhotos: 'Group photos', emoji: 'Custom emoji', other: 'Other files',
}

export interface StorageInfo {
  driver: 'd1' | 'r2' | 's3' | 'disk'
  database: { sizeBytes: number; limitBytes: number; percent: number }
  tables: { name: string; rows: number }[]
  files: {
    /** False when files live in object storage (R2/S3) and are not listed. */
    measured: boolean
    count: number
    bytes: number
    byKind: Record<FileKind, { count: number; bytes: number }>
  }
  retention: { voiceRetentionHours: number }
}

export type FileFilter = 'all' | FileKind | 'unused'
export type FileSort = 'size' | 'date' | 'oldest'
export type PurgeKind = 'photos' | 'voice' | 'other' | 'unused'
export interface FileRefs { messages: number; avatars: number; groupPhotos: number; emoji: number }

export interface StoredFile {
  key: string
  url: string
  type: string
  /** null when the bucket is not measured (R2/S3). */
  bytes: number | null
  createdAt: number | null
  kind: FileKind
  refs: FileRefs
  uploaderName: string | null
}

export interface FileList {
  /** False on R2/S3: the list holds only files the database references, without sizes. */
  measured: boolean
  driver: StorageInfo['driver']
  total: number
  page: number
  pages: number
  pageSize: number
  files: StoredFile[]
}

export interface FileDeleteResult { ok: boolean; key: string; bytes: number; kind: FileKind; refsCleared: number; refs: FileRefs }
export interface PurgePreview { count: number; bytes: number }
export interface PurgeResult { removed: number; bytes: number; more: boolean }

export type WakeJob = 'moderation' | 'scheduled' | 'voice'

export interface SystemStatus {
  runtime: 'node' | 'workers'
  deploy: {
    versionId: string | null; versionTag: string | null; deployedAt: number | null
    version: string | null; startedAt: number | null; nodeVersion: string | null; uptimeSec: number | null
    memory: { rss: number; heapUsed: number } | null
  }
  realtime: { connections: number; onlineUsers: number; staffSockets: number; pendingReceipts: number | null; hubStartedAt: number | null }
  jobs: {
    moderationBacklog: number; scheduledPending: number; nextScheduledAt: number | null
    voiceRetentionHours: number; nextAlarmAt: number | null
  }
  services: {
    aiProviders: { name: string; label: string; configured: boolean; available: boolean; reason: string | null; usedToday: number; dailyLimit: number }[]
    push: boolean; gifs: boolean; workersAiBinding: boolean | null; storageDriver: string; maintenance: boolean
  }
  limits: { plan: string; dashboardUrl: string; items: { name: string; limit: string; note: string }[] }
}

export const systemApi = {
  storage: () => req<StorageInfo>('GET', '/admin/system/storage'),
  status: () => req<SystemStatus>('GET', '/admin/system/status'),
  files: (kind: FileFilter, sort: FileSort, page: number) =>
    req<FileList>('GET', `/admin/system/files?kind=${encodeURIComponent(kind)}&sort=${encodeURIComponent(sort)}&page=${page}`),
  deleteFile: (key: string) => req<FileDeleteResult>('DELETE', `/admin/system/files/${encodeURIComponent(key)}`),
  purgePreview: (kinds: PurgeKind[], olderThanDays: number) =>
    req<PurgePreview>('POST', '/admin/system/purge', { kinds, olderThanDays, dryRun: true }),
  purge: (kinds: PurgeKind[], olderThanDays: number) =>
    req<PurgeResult>('POST', '/admin/system/purge', { kinds, olderThanDays }),
  wake: (job: WakeJob) => req<{ ok: boolean; job: WakeJob }>('POST', '/admin/system/wake', { job }),
}
