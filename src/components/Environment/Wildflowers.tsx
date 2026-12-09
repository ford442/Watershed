import { useMemo } from 'react';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getBiomePalette } from '../../configs/BiomePalettes';
import { createVegetationSurfaceMaterial, updateVegetationSurfaceMaterial } from '../../materials/foliage/createFoliageSurfaceMaterial';
import { resolveMaterialBackend } from '../../rendering/materialBackend';
import { isAutumnLike } from '../../configs/biomes';
import type { FlowerPlacement, WildflowersProps } from './types';
import { PooledInstances } from '../../rendering/instancing/InstancePools';
import { type PooledItem, type PoolSpec } from '../../rendering/instancing/instancePoolTypes';
import { sinHash } from '../../math/hash';

type FlowerVariant = 'bloom' | 'spike' | 'daisy' | 'bell';

const STAMEN_COLOR = new THREE.Color('#f4d35e');
const WHITE = new THREE.Color('#ffffff');
const WILT_COLOR = new THREE.Color('#8a7048');
const DEFAULT_ROTATION = new THREE.Euler();
const DEFAULT_SCALE = new THREE.Vector3(1, 1, 1);

const paintFlat = (geo: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry => {
  const positions = geo.attributes['position'];
  const colors = new Float32Array(positions.count * 3);
  for (let i = 0; i < positions.count; i++) {
    colors[i * 3] = color.r; colors[i * 3 + 1] = color.g; colors[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
};

const mergeCompatibleGeometries = (geometries: THREE.BufferGeometry[]): THREE.BufferGeometry => {
  if (!geometries.length) return new THREE.BufferGeometry();
  const normalized = geometries.map((g) => (g.index ? g.toNonIndexed() : g));
  const attrNames = new Set<string>();
  normalized.forEach((g) => Object.keys(g.attributes).forEach((n) => attrNames.add(n)));
  normalized.forEach((g) => {
    attrNames.forEach((name) => {
      if (!g.getAttribute(name)) {
        const refGeo = normalized.find((h) => h.getAttribute(name));
        const positionAttr = g.getAttribute('position');
        if (!refGeo || !positionAttr) return;
        const ref = refGeo.getAttribute(name);
        g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(positionAttr.count * ref.itemSize), ref.itemSize));
      }
    });
  });
  try {
    return mergeGeometries(normalized) || new THREE.BufferGeometry();
  } catch {
    return new THREE.BufferGeometry();
  }
};

const buildCrossPetals = (width: number, height: number, y: number, count = 3): THREE.BufferGeometry[] => {
  const geometries: THREE.BufferGeometry[] = [];
  for (let i = 0; i < count; i++) {
    const petal = new THREE.PlaneGeometry(width, height);
    petal.translate(0, y, 0);
    petal.rotateY((Math.PI / count) * i);
    geometries.push(petal);
  }
  return geometries;
};

function resolveVariant(variant: string | undefined): FlowerVariant {
  if (variant === 'spike' || variant === 'daisy' || variant === 'bell') return variant;
  return 'bloom';
}

interface FlowerVariantSpec {
  build: () => THREE.BufferGeometry;
  plantHeight: number;
  windStrength: number;
  windSpeed: number;
}

/** Geometry and wind per variant; built once per pool, not once per segment. */
const VARIANT_SPECS: Record<FlowerVariant, FlowerVariantSpec> = {
  bloom: {
    build: () => {
      const bloomPetals = new THREE.IcosahedronGeometry(0.4, 0);
      bloomPetals.scale(1, 0.8, 1);
      bloomPetals.translate(0, 0.3, 0);
      paintFlat(bloomPetals, WHITE);

      const bloomStamen = new THREE.IcosahedronGeometry(0.1, 1);
      bloomStamen.translate(0, 0.52, 0);
      paintFlat(bloomStamen, STAMEN_COLOR);

      const bloom = mergeCompatibleGeometries([bloomPetals, bloomStamen]);
      bloom.computeVertexNormals();
      return bloom;
    },
    plantHeight: 0.6,
    windStrength: 0.05,
    windSpeed: 1.7,
  },
  spike: {
    build: () => {
      const spikeStem = paintFlat(new THREE.CylinderGeometry(0.03, 0.05, 0.95, 5).translate(0, 0.47, 0), WHITE);
      const spikePetals = buildCrossPetals(0.22, 0.55, 0.95, 3).map((geo) => paintFlat(geo, WHITE));
      return mergeCompatibleGeometries([spikeStem, ...spikePetals]);
    },
    plantHeight: 1.5,
    windStrength: 0.07,
    windSpeed: 1.2,
  },
  daisy: {
    build: () => {
      const daisyStem = paintFlat(new THREE.CylinderGeometry(0.03, 0.04, 0.45, 5).translate(0, 0.22, 0), WHITE);
      const daisyBlossoms = [
        ...buildCrossPetals(0.24, 0.18, 0.42, 2),
        ...buildCrossPetals(0.22, 0.16, 0.35, 2).map((geo) => geo.translate(0.16, 0, 0)),
        ...buildCrossPetals(0.2, 0.15, 0.33, 2).map((geo) => geo.translate(-0.14, 0, 0.08)),
      ].map((geo) => paintFlat(geo, WHITE));
      const daisyStamen = paintFlat(new THREE.SphereGeometry(0.07, 6, 4).translate(0, 0.41, 0), STAMEN_COLOR);
      return mergeCompatibleGeometries([daisyStem, ...daisyBlossoms, daisyStamen]);
    },
    plantHeight: 0.65,
    windStrength: 0.04,
    windSpeed: 1.8,
  },
  bell: {
    build: () => {
      const bellStem = paintFlat(new THREE.CylinderGeometry(0.03, 0.05, 0.75, 5).translate(0, 0.36, 0), WHITE);
      const bellBlossoms = [
        new THREE.ConeGeometry(0.12, 0.22, 5).rotateZ(Math.PI / 4.4).translate(0.14, 0.62, 0),
        new THREE.ConeGeometry(0.1, 0.2, 5).rotateZ(-Math.PI / 4.8).translate(-0.12, 0.55, 0.05),
        new THREE.ConeGeometry(0.1, 0.18, 5).rotateX(Math.PI / 7).translate(0.03, 0.5, -0.1),
      ].map((geo) => paintFlat(geo, WHITE));
      return mergeCompatibleGeometries([bellStem, ...bellBlossoms]);
    },
    plantHeight: 1.1,
    windStrength: 0.06,
    windSpeed: 1.4,
  },
};

const FLOWER_VARIANTS: FlowerVariant[] = ['bloom', 'spike', 'daisy', 'bell'];

function createFlowerMaterial(variant: FlowerVariant): THREE.Material {
  const spec = VARIANT_SPECS[variant];
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.85,
    metalness: 0,
    side: THREE.DoubleSide,
    vertexColors: true,
  });
  return createVegetationSurfaceMaterial(resolveMaterialBackend().backend, mat, {
    plantHeight: spec.plantHeight,
    windStrength: spec.windStrength,
    windSpeed: spec.windSpeed,
  });
}

/** One pool per flower variant (`wildflower:<variant>`) across every segment (#595 B.1). */
const FLOWER_POOL: PoolSpec = {
  id: 'wildflower',
  receiveShadow: true,
  colors: true,
  frame: (material, state) => updateVegetationSurfaceMaterial(material, state.clock.elapsedTime),
};

export default function Wildflowers({ transforms, biome = 'canyonSummer' }: WildflowersProps) {
  const itemsByVariant = useMemo(() => {
    const grouped: Record<FlowerVariant, PooledItem[]> = {
      bloom: [],
      spike: [],
      daisy: [],
      bell: [],
    };
    if (!transforms) return grouped;

    const palette = getBiomePalette(biome).wildflowerColors;

    transforms.forEach((t: FlowerPlacement, i: number) => {
      const variant = resolveVariant(t.variant);
      const paletteIndex = t.colorIndex ?? (i % palette.length);
      const color = new THREE.Color(palette[paletteIndex % palette.length]);
      const hueJitter = (t.hueJitter ?? 0) * 0.08;
      const lightnessJitter = (t.lightnessJitter ?? 0) * (isAutumnLike(biome) ? 0.05 : 0.09);
      color.offsetHSL(hueJitter, isAutumnLike(biome) ? -0.1 : 0.04, lightnessJitter);

      const wiltRoll = sinHash(t.position.x * 12.9898 + t.position.z * 78.233 + i);
      const isWilted = wiltRoll < 0.12;
      const baseRotation = t.rotation ?? DEFAULT_ROTATION;
      let rotation = baseRotation;
      if (isWilted) {
        color.lerp(WILT_COLOR, 0.65);
        rotation = new THREE.Euler(
          baseRotation.x + 0.6 + wiltRoll * 0.5,
          baseRotation.y,
          baseRotation.z + (wiltRoll - 0.06) * 0.8,
        );
      }

      grouped[variant].push({
        position: t.position,
        rotation,
        scale: t.scale ?? DEFAULT_SCALE,
        color,
      });
    });

    return grouped;
  }, [transforms, biome]);

  if (!transforms || transforms.length === 0) return null;

  return (
    <>
      {FLOWER_VARIANTS.map((variant) => {
        const items = itemsByVariant[variant];
        if (items.length === 0) return null;
        return (
          <PooledInstances
            key={variant}
            spec={FLOWER_POOL}
            variant={variant}
            geometry={VARIANT_SPECS[variant].build}
            material={() => createFlowerMaterial(variant)}
            items={items}
          />
        );
      })}
    </>
  );
}
