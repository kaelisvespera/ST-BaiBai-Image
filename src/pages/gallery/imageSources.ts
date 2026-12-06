import { normalizeImagePath } from '@/floor/missingImages';
import { promptHash } from '@/floor/storage';
import { isGallerySourcePath } from './legacyImages';

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function galleryKey(path: unknown): string | undefined {
  if (typeof path !== 'string' || path.startsWith('//') || /%(?:2f|5c)/i.test(path)) return;
  const key = normalizeImagePath(path);
  return isGallerySourcePath(key) ? key : undefined;
}

/** The same slot keeps its source when its text changes. Identical prompts in other slots stay separate. */
export function collectImageSources(
  messages: readonly unknown[], scope: string, startIndex = 0,
): Map<string, string> {
  const sources = new Map<string, string>();
  if (!Number.isSafeInteger(startIndex) || startIndex < 0) return sources;
  function collect(extra: unknown, messageIndex: number) {
    if (!record(extra) || !record(extra.bbiImage)) return;
    for (const [swipeKey, bucket] of Object.entries(extra.bbiImage)) {
      const swipe = Number(swipeKey);
      if (!Number.isSafeInteger(swipe) || swipe < 0 || String(swipe) !== swipeKey || !record(bucket)) continue;
      const slots = new Map<number, string>();
      for (const entries of Object.values(bucket)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
          if (!record(entry) || (entry.status != null && entry.status !== 'ready')) continue;
          const slot = entry.slotSeq ?? 0;
          if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0) continue;
          const key = galleryKey(entry.path);
          if (!key || sources.has(key)) continue;
          let source = slots.get(slot);
          if (!source) {
            source = promptHash(JSON.stringify([scope, messageIndex, swipe, slot]));
            slots.set(slot, source);
          }
          sources.set(key, source);
        }
      }
    }
  }
  messages.forEach((message, offset) => {
    if (!record(message)) return;
    const messageIndex = startIndex + offset;
    // An older snapshot may still contain a copy from before a tag moved.
    collect(message.extra, messageIndex);
    if (Array.isArray(message.swipe_info)) {
      for (const snapshot of message.swipe_info) if (record(snapshot)) collect(snapshot.extra, messageIndex);
    }
  });
  return sources;
}
