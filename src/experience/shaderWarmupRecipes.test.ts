import { beforeAll, describe, expect, it } from 'vitest';
import { loadNodeMaterials } from '../materials/nodeMaterials';
import { shaderWarmupRecipes } from './shaderWarmupRecipes';

beforeAll(async () => {
  await loadNodeMaterials();
});

describe('shaderWarmupRecipes', () => {
  it('builds every recipe without throwing', () => {
    for (const recipe of shaderWarmupRecipes()) {
      expect(() => recipe.build(), recipe.id).not.toThrow();
    }
  });

  it('names each recipe once', () => {
    const ids = shaderWarmupRecipes().map((recipe) => recipe.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
