/**
 * Read-only media payload inspector for Google Antigravity conversations.
 *
 * Antigravity stores media files read via `read_file` (videos, images, audio)
 * under `<appDataDir>/brain/<convId>/.system_generated/logs/media/step_<idx>_media_<n>.<ext>`.
 * Every subsequent LLM turn re-transmits active media attachments in the stateless
 * request payload even when Prompt Cache hit rate is >90%, causing TTFT to scale
 * linearly with cumulative media bytes until it hits the 5m0s stream idle timeout.
 */

import { readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

export type MediaPayloadSeverity = 'none' | 'warn' | 'bad';

export interface MediaPayloadSummary {
  totalFiles: number;
  totalBytes: number;
  videoCount: number;
  videoBytes: number;
  imageCount: number;
  imageBytes: number;
  audioCount: number;
  audioBytes: number;
  otherCount: number;
  otherBytes: number;
  afterCompactStepIdx: number;
  severity: MediaPayloadSeverity;
}

export type ChildHealthAlertKind = 'media_timeout' | 'media_bloat' | 'api_timeout' | 'api_retry';

export interface ChildHealthAlert {
  kind: ChildHealthAlertKind;
  severity: 'warn' | 'bad';
  mediaBytes?: number;
  videoCount?: number;
  imageCount?: number;
  totalMediaFiles?: number;
  latestTtftSec?: number;
  retryAttempts?: number;
  errorSummary?: string;
  errorCategory?: string | null;
  lastErrorAtMs?: number;
}

const MB = 1024 * 1024;

export const MEDIA_BLOAT_THRESHOLDS = {
  warnBytes: 25 * MB,
  badBytes: 80 * MB,
  warnVideoCount: 3,
  warnVideoMinBytes: 12 * MB,
  badVideoCount: 6,
  badVideoMinBytes: 45 * MB,
  warnImageCount: 12,
  warnImageMinBytes: 15 * MB,
  heavyMediaTtftBytes: 15 * MB,
  heavyMediaTtftVideos: 2,
  escalateTtftSec: 90,
} as const;

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.heic', '.avif']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus']);
const STEP_MEDIA_RE = /^step_(\d+)_media_/i;

export function createEmptyMediaPayload(afterCompactStepIdx = -1): MediaPayloadSummary {
  return {
    totalFiles: 0,
    totalBytes: 0,
    videoCount: 0,
    videoBytes: 0,
    imageCount: 0,
    imageBytes: 0,
    audioCount: 0,
    audioBytes: 0,
    otherCount: 0,
    otherBytes: 0,
    afterCompactStepIdx,
    severity: 'none',
  };
}

export function classifyMediaPayloadSeverity(input: {
  totalBytes: number;
  videoCount: number;
  imageCount: number;
}): MediaPayloadSeverity {
  const bytes = Math.max(0, Number(input.totalBytes || 0));
  const videos = Math.max(0, Number(input.videoCount || 0));
  const images = Math.max(0, Number(input.imageCount || 0));

  if (
    bytes >= MEDIA_BLOAT_THRESHOLDS.badBytes
    || (videos >= MEDIA_BLOAT_THRESHOLDS.badVideoCount && bytes >= MEDIA_BLOAT_THRESHOLDS.badVideoMinBytes)
  ) {
    return 'bad';
  }
  if (
    bytes >= MEDIA_BLOAT_THRESHOLDS.warnBytes
    || (videos >= MEDIA_BLOAT_THRESHOLDS.warnVideoCount && bytes >= MEDIA_BLOAT_THRESHOLDS.warnVideoMinBytes)
    || (images >= MEDIA_BLOAT_THRESHOLDS.warnImageCount && bytes >= MEDIA_BLOAT_THRESHOLDS.warnImageMinBytes)
  ) {
    return 'warn';
  }
  return 'none';
}

export function isHeavyMediaPayload(media: MediaPayloadSummary | null | undefined): boolean {
  if (!media || media.totalFiles <= 0) return false;
  return (
    media.severity !== 'none'
    || media.totalBytes >= MEDIA_BLOAT_THRESHOLDS.heavyMediaTtftBytes
    || media.videoCount >= MEDIA_BLOAT_THRESHOLDS.heavyMediaTtftVideos
  );
}

export function isTimeoutLikeError(summary?: string | null, rawError?: string | null): boolean {
  const combined = `${summary || ''} ${rawError || ''}`;
  return /stream idle timeout|context deadline exceeded|deadline[_ ]exceeded|i\/o timeout|\btimed out\b|\btimeout\b/i.test(
    combined,
  );
}

export function formatMediaBytes(bytes: number): string {
  const b = Math.max(0, Number(bytes || 0));
  if (b >= 1024 * MB) return `${(b / (1024 * MB)).toFixed(2)} GB`;
  if (b >= 100 * MB) return `${Math.round(b / MB)} MB`;
  if (b >= MB) return `${(b / MB).toFixed(1).replace(/\.0$/, '')} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${Math.round(b)} B`;
}

export function formatMediaKindSummary(
  media: {
    videoCount?: number;
    imageCount?: number;
    audioCount?: number;
    totalFiles?: number;
    totalMediaFiles?: number;
  },
  lang: 'en' | 'zh',
): string {
  const videos = Math.max(0, Number(media.videoCount || 0));
  const images = Math.max(0, Number(media.imageCount || 0));
  const audio = Math.max(0, Number(media.audioCount || 0));
  const total = Math.max(0, Number(media.totalFiles ?? media.totalMediaFiles ?? 0));
  const bits: string[] = [];
  if (videos > 0) {
    bits.push(lang === 'zh' ? `${videos} 视频` : `${videos} ${videos === 1 ? 'video' : 'videos'}`);
  }
  if (images > 0) {
    bits.push(lang === 'zh' ? `${images} 图片` : `${images} ${images === 1 ? 'image' : 'images'}`);
  }
  if (audio > 0) {
    bits.push(lang === 'zh' ? `${audio} 音频` : `${audio} audio`);
  }
  if (!bits.length && total > 0) {
    bits.push(lang === 'zh' ? `${total} 媒体` : `${total} ${total === 1 ? 'media' : 'media files'}`);
  }
  return bits.join(lang === 'zh' ? ' + ' : ' + ');
}

export function resolveConversationMediaDir(dbPath: string, convId?: string): string {
  if (!dbPath) return '';
  const id = convId || basename(dbPath, '.db');
  if (!id) return '';
  const appDataDir = dirname(dirname(dbPath));
  return join(appDataDir, 'brain', id, '.system_generated', 'logs', 'media');
}

const mediaDirCache = new Map<string, { sig: string; summary: MediaPayloadSummary }>();
const MEDIA_CACHE_MAX = 160;

export function clearMediaPayloadCache(): void {
  mediaDirCache.clear();
}

export function inspectMediaPayload(
  dbPath: string,
  convId?: string,
  afterCompactStepIdx = -1,
  explicitMediaDir?: string,
): MediaPayloadSummary {
  const mediaDir = explicitMediaDir || resolveConversationMediaDir(dbPath, convId);
  if (!mediaDir) return createEmptyMediaPayload(afterCompactStepIdx);

  let dirStat;
  try {
    dirStat = statSync(mediaDir);
    if (!dirStat.isDirectory()) return createEmptyMediaPayload(afterCompactStepIdx);
  } catch {
    return createEmptyMediaPayload(afterCompactStepIdx);
  }

  const cacheKey = `${mediaDir}|${afterCompactStepIdx}`;
  const dirSig = `${dirStat.mtimeMs}:${dirStat.size}`;
  const cached = mediaDirCache.get(cacheKey);
  if (cached && cached.sig === dirSig) {
    mediaDirCache.delete(cacheKey);
    mediaDirCache.set(cacheKey, cached);
    return cached.summary;
  }

  let entries: string[];
  try {
    entries = readdirSync(mediaDir);
  } catch {
    return createEmptyMediaPayload(afterCompactStepIdx);
  }

  let totalFiles = 0;
  let totalBytes = 0;
  let videoCount = 0;
  let videoBytes = 0;
  let imageCount = 0;
  let imageBytes = 0;
  let audioCount = 0;
  let audioBytes = 0;
  let otherCount = 0;
  let otherBytes = 0;

  for (const name of entries) {
    if (!name || name.startsWith('.')) continue;
    if (afterCompactStepIdx >= 0) {
      const m = STEP_MEDIA_RE.exec(name);
      if (m) {
        const stepIdx = Number(m[1]);
        if (Number.isFinite(stepIdx) && stepIdx <= afterCompactStepIdx) continue;
      }
    }
    let st;
    try {
      st = statSync(join(mediaDir, name));
      if (!st.isFile()) continue;
    } catch {
      continue;
    }
    const size = Math.max(0, Number(st.size || 0));
    const ext = extname(name).toLowerCase();
    totalFiles += 1;
    totalBytes += size;
    if (VIDEO_EXTS.has(ext)) {
      videoCount += 1;
      videoBytes += size;
    } else if (IMAGE_EXTS.has(ext)) {
      imageCount += 1;
      imageBytes += size;
    } else if (AUDIO_EXTS.has(ext)) {
      audioCount += 1;
      audioBytes += size;
    } else {
      otherCount += 1;
      otherBytes += size;
    }
  }

  const summary: MediaPayloadSummary = {
    totalFiles,
    totalBytes,
    videoCount,
    videoBytes,
    imageCount,
    imageBytes,
    audioCount,
    audioBytes,
    otherCount,
    otherBytes,
    afterCompactStepIdx,
    severity: classifyMediaPayloadSeverity({ totalBytes, videoCount, imageCount }),
  };

  if (mediaDirCache.size >= MEDIA_CACHE_MAX) {
    const oldest = mediaDirCache.keys().next().value;
    if (oldest !== undefined) mediaDirCache.delete(oldest);
  }
  mediaDirCache.set(cacheKey, { sig: dirSig, summary });
  return summary;
}

export interface BuildChildHealthAlertInput {
  mediaPayload?: MediaPayloadSummary | null;
  latestTtftSec?: number;
  trailingError?: {
    attemptCount: number;
    summary: string;
    category: string | null;
    rawError: string;
    lastAttemptAtMs: number;
  } | null;
}

export function buildChildHealthAlert(input: BuildChildHealthAlertInput): ChildHealthAlert | null {
  const media = input.mediaPayload || null;
  const ttft = Math.max(0, Number(input.latestTtftSec || 0));
  const err = input.trailingError || null;
  const hasHeavyMedia = isHeavyMediaPayload(media);
  const errIsTimeout = Boolean(err && isTimeoutLikeError(err.summary, err.rawError));

  // 1. Heavy media + timeout: the exact 5m stream idle timeout cliff
  if (hasHeavyMedia && errIsTimeout && media) {
    return {
      kind: 'media_timeout',
      severity: 'bad',
      mediaBytes: media.totalBytes,
      videoCount: media.videoCount,
      imageCount: media.imageCount,
      totalMediaFiles: media.totalFiles,
      ...(ttft > 0 ? { latestTtftSec: Number(ttft.toFixed(1)) } : {}),
      retryAttempts: Math.max(1, err!.attemptCount || 1),
      errorSummary: err!.summary || 'Stream idle timeout',
      errorCategory: err!.category || 'network',
      ...(err!.lastAttemptAtMs > 0 ? { lastErrorAtMs: err!.lastAttemptAtMs } : {}),
    };
  }

  // 2. Severe or warning media bloat (escalates to bad if TTFT already >= 90s)
  if (media && (media.severity !== 'none' || (hasHeavyMedia && ttft >= MEDIA_BLOAT_THRESHOLDS.escalateTtftSec))) {
    const escalatedBad =
      media.severity === 'bad'
      || ttft >= MEDIA_BLOAT_THRESHOLDS.escalateTtftSec
      || Boolean(err && err.attemptCount >= 1);
    return {
      kind: 'media_bloat',
      severity: escalatedBad ? 'bad' : 'warn',
      mediaBytes: media.totalBytes,
      videoCount: media.videoCount,
      imageCount: media.imageCount,
      totalMediaFiles: media.totalFiles,
      ...(ttft > 0 ? { latestTtftSec: Number(ttft.toFixed(1)) } : {}),
      ...(err && err.attemptCount > 0
        ? {
            retryAttempts: err.attemptCount,
            errorSummary: err.summary,
            errorCategory: err.category,
            ...(err.lastAttemptAtMs > 0 ? { lastErrorAtMs: err.lastAttemptAtMs } : {}),
          }
        : {}),
    };
  }

  // 3. Standalone trailing API timeout (even without heavy media)
  if (err && errIsTimeout) {
    return {
      kind: 'api_timeout',
      severity: 'bad',
      ...(ttft > 0 ? { latestTtftSec: Number(ttft.toFixed(1)) } : {}),
      retryAttempts: Math.max(1, err.attemptCount || 1),
      errorSummary: err.summary || 'Stream idle timeout',
      errorCategory: err.category || 'network',
      ...(err.lastAttemptAtMs > 0 ? { lastErrorAtMs: err.lastAttemptAtMs } : {}),
    };
  }

  // 4. Trailing repeated API retry failure (capacity / rate limit / 2+ attempts)
  if (err && (err.attemptCount >= 2 || err.category === 'capacity' || err.category === 'rate_limit')) {
    return {
      kind: 'api_retry',
      severity: err.attemptCount >= 3 || err.category === 'capacity' || err.category === 'rate_limit' ? 'bad' : 'warn',
      ...(ttft > 0 ? { latestTtftSec: Number(ttft.toFixed(1)) } : {}),
      retryAttempts: Math.max(1, err.attemptCount || 1),
      errorSummary: err.summary || 'API error',
      errorCategory: err.category,
      ...(err.lastAttemptAtMs > 0 ? { lastErrorAtMs: err.lastAttemptAtMs } : {}),
    };
  }

  return null;
}
