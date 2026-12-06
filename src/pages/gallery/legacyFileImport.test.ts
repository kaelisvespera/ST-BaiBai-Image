import { beforeEach, describe, expect, it, vi } from 'vitest';

import { uploadBase64File } from '@/floor/upload';
import type { STContext } from '@/st/context';
import { verifyLegacyFileBatch } from './legacyFiles';
import { importLegacyFiles } from './legacyFileImport';

vi.mock('@/floor/upload', () => ({ uploadBase64File: vi.fn() }));
vi.mock('./legacyFiles', () => ({ verifyLegacyFileBatch: vi.fn() }));

const ctx = { characters: [{ name: 'Alice', avatar: 'A.png' }] } as STContext;
const base = 'bbi_Old-Chat_0_010a7b0d9e85f0-gm61jqu4x7b1a.png';
const actor = 'bbi_08d113c149d30c_1_010a7b0d9e85f0-gm61jrd945n0r.jpg';
const third = base.replace('Old-Chat', 'Second-Chat');
const fourth = base.replace('Old-Chat', 'Third-Chat');
const key = (name: string) => 'user/files/' + name;

function file(name: string) {
  return new File([new Uint8Array([1, 2, 3])], name, { lastModified: 456 });
}

beforeEach(() => vi.resetAllMocks());

describe('从选中的旧原图恢复图库', () => {
  it('跳过无关文件和同名重复，引用仍存在的原件，仅上传确认缺失的选中文件', async () => {
    const existing = file(base);
    const missing = file(actor);
    const unknown = file(third);
    const existingRead = vi.spyOn(existing, 'arrayBuffer');
    const unknownRead = vi.spyOn(unknown, 'arrayBuffer');
    vi.mocked(verifyLegacyFileBatch).mockResolvedValue({ [key(base)]: true, [key(actor)]: false });
    vi.mocked(uploadBase64File).mockResolvedValue('/' + key(actor));
    const known = { key: key(base), name: '原角色', prompt: '原提示词', seed: 3, createdAt: 123 };
    const result = await importLegacyFiles(ctx, [existing, missing, unknown, file('avatar.png'), file(base)], [known], new AbortController().signal);
    expect(result).toEqual({ rows: [known, { key: key(actor), name: 'Alice', prompt: '', seed: null, createdAt: 456 }], restored: 1, ignored: 2, unverified: 1, failed: 0 });
    expect(existingRead).not.toHaveBeenCalled();
    expect(unknownRead).not.toHaveBeenCalled();
    expect(uploadBase64File).toHaveBeenCalledExactlyOnceWith(actor, 'AQID');
  });

  it('上传返回异路径或文件损坏时不索引，剩余图片仍能恢复', async () => {
    const broken = file(actor);
    vi.spyOn(broken, 'arrayBuffer').mockRejectedValue(new Error('无法读取'));
    vi.mocked(verifyLegacyFileBatch).mockResolvedValue({ [key(base)]: false, [key(actor)]: false, [key(third)]: true, [key(fourth)]: false });
    vi.mocked(uploadBase64File).mockResolvedValueOnce(key('other.png')).mockResolvedValueOnce(key(fourth));
    const result = await importLegacyFiles(ctx, [file(base), broken, file(third), file(fourth)], [], new AbortController().signal);
    expect(result.failed).toBe(2);
    expect(result.restored).toBe(1);
    expect(result.rows.map(row => [row.key, row.name])).toEqual([[key(third), '未归类旧图'], [key(fourth), '未归类旧图']]);
  });

  it('分批核验，无法核验的文件保持原状，用户取消后返回已处理结果', async () => {
    const files = Array.from({ length: 102 }, (_, n) => file(base.replace('Old-Chat', 'batch-' + n)));
    vi.mocked(verifyLegacyFileBatch).mockRejectedValueOnce(new Error('暂不可用')).mockResolvedValueOnce({
      [key(files[100].name)]: true, [key(files[101].name)]: true,
    });
    const controller = new AbortController();
    const result = await importLegacyFiles(ctx, files, [], controller.signal, (done, total) => {
      expect(total).toBe(102);
      if (done === 101) controller.abort();
    });
    expect(vi.mocked(verifyLegacyFileBatch).mock.calls.map(call => call[1].length)).toEqual([100, 2]);
    expect(result.unverified).toBe(100);
    expect(result.rows.map(row => row.key)).toEqual([key(files[100].name)]);
    expect(uploadBase64File).not.toHaveBeenCalled();
  });
});
