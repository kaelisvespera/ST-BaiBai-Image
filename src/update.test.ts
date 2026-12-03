import { afterEach, describe, expect, it, vi } from 'vitest';
import { isNewer, performUpdate } from './update';

describe('isNewer', () => {
  it('compares numeric version segments', () => {
    expect(isNewer('0.1.3', '0.1.2')).toBe(true);
    expect(isNewer('0.1', '0.1.0')).toBe(false);
    expect(isNewer('1.0.0', '1.0.1')).toBe(false);
  });
});

describe('extension updates', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([true, false])('reloads only if TT actually pulled a change (up to date: %s)', async isUpToDate => {
    vi.useFakeTimers();
    const reload = vi.fn();
    vi.stubGlobal('location', { reload });
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json([{ name: 'third-party/ST-BaiBai-Image', type: 'global' }]))
      .mockResolvedValueOnce(Response.json({ isUpToDate, shortCommitHash: '1234567' }));
    vi.stubGlobal('fetch', fetch);
    const result = await performUpdate();
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ extensionName: 'ST-BaiBai-Image', global: true });
    vi.runAllTimers();
    expect(reload).toHaveBeenCalledTimes(isUpToDate ? 0 : 1);
    expect(result).toBe(isUpToDate ? 'current' : 'updated');
  });

  it('stops before updating when TT cannot identify the installed extension', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json([]));
    vi.stubGlobal('fetch', fetch);
    await expect(performUpdate()).rejects.toThrow('扩展管理');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
