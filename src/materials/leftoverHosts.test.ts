import * as THREE from 'three';
import { loadNodeMaterials, resetNodeMaterialsCache } from './nodeMaterials';
import { createCloudMaterial, createMoonMaterial, createSkyDomeMaterial, createStarMaterial } from './sky/createSkyMaterials';
import { createWeatherParticleMaterial } from './weather/createWeatherParticleMaterial';
import {
  createRainbowMaterial,
  createPondFogMaterial,
  createSplashBowWaveMaterial,
  createRockFoamMaterial,
  createMistMaterial,
  createSunShaftMoteMaterial,
} from './vfx/createVfxMaterials';
import {
  createVegetationSurfaceMaterial,
  createTreeSurfaceMaterial,
  createRockSurfaceMaterial,
} from './foliage/createFoliageSurfaceMaterial';
import { createFishBodyMaterial, createFishRingMaterial } from './critters/createCritterMaterials';

const isNodeMaterial = (material: THREE.Material) => /NodeMaterial$/.test(material.type);

beforeAll(async () => {
  await loadNodeMaterials();
});

describe('sky, weather, VFX, foliage and critter hosts', () => {
  it('builds node cloud and star materials', () => {
    const cloud = createCloudMaterial({
      opacity: 0.4,
      sunsetBlend: 0,
      overcastBlend: 0,
      cloudColorA: new THREE.Color('#fff'),
      cloudColorB: new THREE.Color('#ccc'),
      sunDir2D: new THREE.Vector3(1, 0, 0),
    });
    const stars = createStarMaterial({ uOpacity: 0.2 });
    expect(isNodeMaterial(cloud)).toBe(true);
    expect(isNodeMaterial(stars)).toBe(true);
  });

  it('builds node moon and sky dome materials', () => {
    const moon = createMoonMaterial(0.35);
    const dome = createSkyDomeMaterial({
      zenithColor: new THREE.Color('#1a2a4a'),
      horizonColor: new THREE.Color('#8aa0c0'),
      sunColor: new THREE.Color('#ffd080'),
      sunDir: new THREE.Vector3(0.2, 0.8, 0.1),
    });
    expect(isNodeMaterial(moon)).toBe(true);
    expect(isNodeMaterial(dome)).toBe(true);
    expect(moon.userData['uniforms']).toHaveProperty('uPhase');
  });

  it('builds a node material for every weather layer', () => {
    for (const kind of ['rain', 'snow', 'splash'] as const) {
      expect(isNodeMaterial(createWeatherParticleMaterial({ kind }))).toBe(true);
    }
  });

  // A THREE.Points draws one pixel per particle on the node backends, so every
  // particle material sizes a sprite instead (materials/particles.ts).
  it('places every particle material as a sized point sprite', () => {
    const particles = [
      createWeatherParticleMaterial({ kind: 'rain' }),
      createWeatherParticleMaterial({ kind: 'snow' }),
      createWeatherParticleMaterial({ kind: 'splash' }),
      createStarMaterial({ uOpacity: 1 }),
      createSunShaftMoteMaterial({ colorBase: new THREE.Color('#fff'), opacity: 0.4, flowSpeed: 1 }),
    ];
    for (const material of particles) {
      expect(isNodeMaterial(material)).toBe(true);
      expect(material.userData['__nodeSlots']?.sizeNode).toBeDefined();
      expect((material as THREE.Material & { sizeAttenuation?: boolean }).sizeAttenuation).toBe(false);
    }
  });

  // Node materials fog by default; sky, weather and VFX layers draw past the fog.
  it('keeps sky, weather and VFX layers out of the fog', () => {
    const layers = [
      createWeatherParticleMaterial({ kind: 'rain' }),
      createStarMaterial({ uOpacity: 1 }),
      createCloudMaterial({
        opacity: 0.5,
        sunsetBlend: 0,
        overcastBlend: 0,
        cloudColorA: new THREE.Color('#fff'),
        cloudColorB: new THREE.Color('#fff'),
        sunDir2D: new THREE.Vector3(),
      }),
      createSkyDomeMaterial({
        zenithColor: new THREE.Color('#00f'),
        horizonColor: new THREE.Color('#fff'),
        sunColor: new THREE.Color('#ff0'),
        sunDir: new THREE.Vector3(0, 1, 0),
      }),
      createRainbowMaterial({ opacity: 0.4, sunDirection: new THREE.Vector3(0, 1, 0) }),
      createMistMaterial({ colorBase: new THREE.Color('#fff'), flowSpeed: 1, isSlotCanyon: false }),
      createRockFoamMaterial({ flowSpeed: 1, colorBase: new THREE.Color('#fff') }),
    ];
    for (const material of layers) {
      expect(isNodeMaterial(material)).toBe(true);
      expect((material as THREE.Material & { fog?: boolean }).fog).toBe(false);
    }
  });

  it('builds dedicated VFX node materials', () => {
    const rainbow = createRainbowMaterial({ opacity: 0.4, sunDirection: new THREE.Vector3(0, 1, 0) });
    const fog = createPondFogMaterial({ tintColor: new THREE.Color('#ccc') });
    const splash = createSplashBowWaveMaterial();
    const foam = createRockFoamMaterial({ flowSpeed: 1, colorBase: new THREE.Color('#fff') });
    for (const material of [rainbow, fog, splash, foam]) expect(isNodeMaterial(material)).toBe(true);
  });

  it('builds foliage and critter node surfaces', () => {
    const source = new THREE.MeshStandardMaterial({ color: '#3a5' });
    const vegetation = createVegetationSurfaceMaterial(source, { windStrength: 0.1 });
    const tree = createTreeSurfaceMaterial(source);
    const rock = createRockSurfaceMaterial(source);
    const fish = createFishBodyMaterial(source);
    const ring = createFishRingMaterial(new THREE.MeshBasicMaterial({ color: '#fff' }));
    for (const material of [vegetation, tree, rock, fish, ring]) {
      expect(material).not.toBe(source);
      expect(isNodeMaterial(material)).toBe(true);
    }
  });

  it('refuses to build before the node modules are loaded, with no other material to fall back to', async () => {
    resetNodeMaterialsCache();
    try {
      expect(() => createStarMaterial({ uOpacity: 1 })).toThrow(/loadNodeMaterials/);
      expect(() => createRainbowMaterial({ opacity: 0.4, sunDirection: new THREE.Vector3(0, 1, 0) })).toThrow(
        /loadNodeMaterials/,
      );
    } finally {
      await loadNodeMaterials();
    }
  });
});
