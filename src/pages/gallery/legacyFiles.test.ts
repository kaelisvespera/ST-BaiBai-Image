import { afterEach, describe, expect, it, vi } from 'vitest';
import { findMissingLegacyFiles } from './legacyFiles';

afterEach(() => vi.unstubAllGlobals());

describe('legacy image file verification', () => {
  const ctx = { getRequestHeaders: () => ({ 'X-CSRF-Token': 'fixture' }) };
  it('checks files in batches and only treats an explicit false as missing', async () => {
    const keys = Array.from({ length: 205 }, (_, n) => 'user/files/bbi_' + n + '.png');
    const sizes: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      expect(url).toBe('/api/files/verify');
      expect(init.headers).toEqual(ctx.getRequestHeaders());
      const { urls } = JSON.parse(init.body);
      sizes.push(urls.length);
      return Response.json({ [urls[0]]: false, [urls[1]]: true });
    }));
    expect(await findMissingLegacyFiles(ctx, keys)).toEqual(new Set([keys[0], keys[100], keys[200]]));
    expect(sizes).toEqual([100, 100, 5]);
  });

  it('keeps files with unknown status if verification is unavailable', async () => {
    const request = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', request);
    expect(await findMissingLegacyFiles(ctx, ['user/files/bbi_image.png'])).toEqual(new Set());
    expect(await findMissingLegacyFiles(ctx, [])).toEqual(new Set());
    expect(request).toHaveBeenCalledTimes(1);
  });
});
