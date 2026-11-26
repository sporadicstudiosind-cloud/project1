import { req } from '../../../api'

export type FileKind = 'photos' | 'voice' | 'avatars' | 'groupPhotos' | 'emoji' | 'other'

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
    largest: { id: string; name: string; url: string; type: string; bytes: number; createdAt: number; kind: FileKind; uploaderName: string | null }[]
  }
  retention: { voiceRetentionHours: number }
}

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
  wake: (job: WakeJob) => req<{ ok: boolean; job: WakeJob }>('POST', '/admin/system/wake', { job }),
}
