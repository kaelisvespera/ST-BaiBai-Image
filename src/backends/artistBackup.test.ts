import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyArtistBackupImport, buildArtistBackupZip, parseArtistBackupZip } from './artistBackup';
import { MAX_PREVIEW_BYTES } from './artistBackup.worker';
import { newNaiArtist, type NaiArtistPreset } from '@/state/settings';

const manifest = (artists: unknown[]) => strToU8(JSON.stringify({
  format: 'bbi-artist-backup', version: 1, artists,
}));

describe('画师串备份范围与兼容性', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('只导出本机画师串目录中的预览，无法读取的预览仍保留画师文本', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const presets = [
      '/user/images/其他目录/example.jpg',
      '/user/images/柏宝绘_画师串/data.json',
      'https://example.invalid/image.jpg',
    ].map((previewPath, i) => ({ ...newNaiArtist(String(i)), prompt: 'artist:test', previewPath }));
    const parsed = await parseArtistBackupZip(await buildArtistBackupZip(presets, [], []), []);
    expect(fetch).not.toHaveBeenCalled();
    expect(parsed.manifest.artists.map(artist => artist.prompt)).toEqual(presets.map(p => p.prompt));
    expect(parsed.previews.size).toBe(0);
  });

  it('支持旧版压缩包，忽略无关文件和格式错误的可选 Vibe 组', async () => {
    const bytes = zipSync({
      'manifest.json': manifest([
        { name: 'A', prompt: 'artist:a', previewFile: 'notes.txt', boundQuickVibeGroup: { items: {} } },
        { name: 'B', prompt: 'artist:b' },
      ]),
      'notes.txt': strToU8('notes'),
    }, { level: 6 });
    const archive = await parseArtistBackupZip(bytes, []);
    const target: NaiArtistPreset[] = [];
    expect(archive.previews.size).toBe(0);
    expect((await applyArtistBackupImport(archive, 'copy', target, [], [], [])).imported).toBe(2);
    expect(target.map(artist => artist.prompt)).toEqual(['artist:a', 'artist:b']);
  });

  it('在上传前拒绝超过单图限制的预览', async () => {
    const bytes = zipSync({
      'manifest.json': manifest([{ name: 'A', previewFile: 'previews/0.jpg' }]),
      'previews/0.jpg': new Uint8Array(MAX_PREVIEW_BYTES + 1),
    }, { level: 0 });
    await expect(parseArtistBackupZip(bytes, [])).rejects.toThrow('超过限制');
  });
});
