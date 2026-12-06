import { expect, it } from 'vitest';
import { bonusSettingsDefaults, listAllBonusPresets, loadBonusPresetPack, normalizeBonusSettings, rollBonusPresets } from './bonusPresets';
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
  expect(new Set(bonusPresetPackIds).size).toBe(226);
  const baseRows = listAllBonusPresets(defaults);
  expect(baseRows).toHaveLength(251);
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
});
