import { expect, it } from 'vitest';
import {
  applyBonusBackupImport,
  batchSetBonusPresetsEnabled,
  bonusSettingsDefaults,
  createCustomBonusCategory,
  getBonusDisplayTitles,
  getBonusRandomPool,
  listAllBonusPresets,
  listBonusBackupEntries,
  loadBonusPresetPack,
  moveBonusPresetsToCategory,
  normalizeBonusSettings,
  parseBonusBackupLibrary,
  rollBonusPresets,
  serializeBonusBackup,
} from './bonusPresets';
import { bonusPresetPackIds } from './bonusPresetPackIds';

it('keeps the additional catalog lazy and preserves existing edits when the pack is loaded', async () => {
  const defaults = bonusSettingsDefaults();
  const editedId = 'bn_daily_dwarf_tavern';
  const changedPrompt = 'user-edited direction';
  const disabledId = 'bn_daily_desert_caravan';
  const cfg = normalizeBonusSettings({
    ...defaults,
    builtinOverrides: { [disabledId]: { enabled: false } },
    customPresets: [{ ...listAllBonusPresets()[0], id: editedId, prompt: changedPrompt, builtin: false }],
  });
  expect(defaults.mode).toBe('off');
  expect(listAllBonusPresets(defaults)).toHaveLength(32);
  expect(cfg.builtinOverrides[disabledId]).toEqual({ enabled: false });
  await Promise.all([loadBonusPresetPack(), loadBonusPresetPack()]);
  const { default: pack } = await import('./bonusPresetPack');
  expect(pack.map(row => row.id)).toEqual(bonusPresetPackIds);
  expect(new Set(bonusPresetPackIds).size).toBe(969);
  const baseRows = listAllBonusPresets(defaults);
  expect(baseRows).toHaveLength(994);
  const base = new Map(baseRows.map(row => [row.id, row]));
  for (const row of pack) expect(base.get(row.id)).toEqual({ ...row, builtin: true });
  const personalized = listAllBonusPresets(cfg);
  expect(personalized.filter(row => row.id === editedId)).toEqual([
    expect.objectContaining({ id: editedId, prompt: changedPrompt, builtin: false }),
  ]);
  expect(personalized.find(row => row.id === disabledId)?.enabled).toBe(false);
  expect(normalizeBonusSettings(cfg).mode).toBe('off');
  const withoutDaily = {
    ...defaults,
    builtinOverrides: Object.fromEntries(baseRows.filter(row => row.category === 'daily').map(row => [row.id, { enabled: false }])),
  };
  expect(rollBonusPresets(withoutDaily, 1, { category: 'daily' })).toEqual([]);

  expect(baseRows.filter(row => row.id.startsWith('bn_closeup_'))).toHaveLength(76);
  expect(base.get('bn_closeup_01')).toMatchObject({ builtin: true, category: 'editorial' });
  expect(base.get('bn_meal_morning_egg')).toMatchObject({ builtin: true, category: 'daily' });
  const photo = base.get('bn_photo_daily_01')!;
  const backup = parseBonusBackupLibrary(serializeBonusBackup(defaults, new Set([photo.id])));
  expect(backup.builtinOverrides[photo.id]).toMatchObject({ name: photo.name, prompt: photo.prompt });
  expect(listBonusBackupEntries(backup).map(row => row.id)).toEqual([photo.id]);

  const legacy = parseBonusBackupLibrary(JSON.stringify({
    version: 1, settings: { mode: 'always', customPresets: [{ ...photo, prompt: 'personalized photo prompt' }] },
  }));
  const { next, summary } = applyBonusBackupImport(defaults, legacy);
  expect(summary).toMatchObject({ added: 0, overwritten: 1, skipped: 0 });
  expect(next.mode).toBe('off');
  expect(listAllBonusPresets(next)).toHaveLength(994);
  expect(listAllBonusPresets(next).find(row => row.id === photo.id)?.prompt).toBe('personalized photo prompt');

  const sameName = ['bn_nsfw_doctor_coat', 'bn_cp_doctor'].map(id => base.get(id)!);
  expect(sameName[0]?.name).toBe(sameName[1]?.name);
  expect(sameName[0]?.prompt).not.toBe(sameName[1]?.prompt);
  const numbered = getBonusDisplayTitles(baseRows);
  expect(sameName.map(row => numbered.get(row.id))).toEqual(sameName.map((row, i) => `${row.name}（${i + 1}）`));
  const sameNameBackup = JSON.parse(serializeBonusBackup(defaults, new Set(sameName.map(row => row.id))));
  expect(sameName.map(row => sameNameBackup.library.builtinOverrides[row.id].name)).toEqual(sameName.map(row => row.name));

  const renamed = applyBonusBackupImport(next, {
    ...legacy,
    customPresets: [{ ...legacy.customPresets[0]!, name: '我的生活照' }],
  }).next;
  expect(renamed.customPresets).toHaveLength(1);
  expect(renamed.customPresets[0]).toMatchObject({ id: photo.id, name: '我的生活照' });

  const copied = applyBonusBackupImport(renamed, backup, { duplicateStrategy: 'copy' }).next;
  expect(copied.customPresets.map(row => row.name)).toEqual(['我的生活照', `${photo.name} 副本`]);
  expect(copied.customPresets[1]?.prompt).toBe(photo.prompt);

  const organized = bonusSettingsDefaults();
  const category = createCustomBonusCategory(organized, { name: '测试合集', baseCategory: 'nsfw', isNsfw: true });
  expect(moveBonusPresetsToCategory(organized, new Set([photo.id]), category.id)).toBe(1);
  expect(getBonusRandomPool(organized, category.id).map(row => row.id)).toEqual([photo.id]);
  expect(getBonusRandomPool(organized).some(row => row.id === photo.id)).toBe(false);
  expect(batchSetBonusPresetsEnabled(organized, new Set([photo.id]), false)).toBe(1);
  expect(rollBonusPresets(organized, 1, { category: category.id })).toEqual([]);
  organized.disabledCategories = ['editorial', 'daily', 'au', 'nsfw', category.id];
  expect(rollBonusPresets(organized, 3)).toEqual([]);
});
