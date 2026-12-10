import type * as THREE from 'three';
import { requireNodeMaterials } from '../nodeMaterials';
import type { WeatherParticleInit } from './WeatherNodeMaterial';

export function createWeatherParticleMaterial(init: WeatherParticleInit): THREE.Material {
  return requireNodeMaterials().weather.createWeatherParticleNodeMaterial(init);
}
