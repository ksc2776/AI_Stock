import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  collectMaterialTextures,
  disposeObject3D,
  ensureClonedMaterial,
} from './MaterialCustomizer';

export const MAX_CACHE_ENTRIES = 16;

export interface GlbLoaderLike {
  load: (
    url: string,
    onLoad: (gltf: { scene: THREE.Group }) => void,
    onProgress?: undefined,
    onError?: (error: unknown) => void,
  ) => void;
}

export interface AssetCacheStats {
  size: number;
  inFlight: number;
  hits: number;
  misses: number;
}

const cache = new Map<string, THREE.Group>();
const inFlight = new Map<string, Promise<THREE.Group>>();
let hits = 0;
let misses = 0;
let cacheGeneration = 0;

function markMaterialAndTexturesShared(material: THREE.Material | null | undefined): void {
  if (!material) {
    return;
  }
  material.userData = {
    ...material.userData,
    sharedAsset: true,
  };
  for (const texture of collectMaterialTextures(material)) {
    texture.userData = {
      ...texture.userData,
      sharedAsset: true,
    };
  }
}

/**
 * 캐시된 원본 씬의 Geometry, Material, 내장 Texture에 `userData.sharedAsset = true`를 마킹한다.
 */
function markSharedAssets(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Line ||
      node instanceof THREE.Points
    ) {
      if (node.geometry instanceof THREE.BufferGeometry) {
        node.geometry.userData = {
          ...node.geometry.userData,
          sharedAsset: true,
        };
      }
      if (Array.isArray(node.material)) {
        for (const mat of node.material) {
          markMaterialAndTexturesShared(mat);
        }
      } else {
        markMaterialAndTexturesShared(node.material);
      }
      return;
    }

    if (node instanceof THREE.Sprite) {
      markMaterialAndTexturesShared(node.material);
    }
  });
}

function cloneInstanceMaterial(rawMaterial: THREE.Material): THREE.Material {
  const cloned = ensureClonedMaterial(rawMaterial);
  const nextUserData: Record<string, unknown> = { ...cloned.userData };
  delete nextUserData.sharedAsset;
  cloned.userData = nextUserData;
  return cloned;
}

/**
 * 캐시된 원본 템플릿을 인스턴스용으로 복제한다.
 * Geometry와 내장 Texture는 공유 보호를 유지하고, Material만 인스턴스별로 분리한다.
 */
function clonePrototypeForInstance(proto: THREE.Group): THREE.Group {
  const instance = proto.clone(true);

  instance.traverse((node) => {
    if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Line ||
      node instanceof THREE.Points
    ) {
      if (Array.isArray(node.material)) {
        node.material = node.material.map(cloneInstanceMaterial);
      } else if (node.material) {
        node.material = cloneInstanceMaterial(node.material);
      }
      return;
    }

    if (node instanceof THREE.Sprite && node.material) {
      node.material = cloneInstanceMaterial(node.material) as THREE.SpriteMaterial;
    }
  });

  return instance;
}

function storeInLruCache(url: string, scene: THREE.Group): void {
  if (cache.has(url)) {
    cache.delete(url);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      const evicted = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (evicted) {
        disposeObject3D(evicted, { disposeSharedAssets: true });
      }
    }
  }
  cache.set(url, scene);
}

/**
 * GLB 씬을 LRU 캐시(최대 16개) 및 in-flight 중복 병합으로 로드하고,
 * 호출자 전용으로 머티리얼이 격리된 복제 인스턴스를 반환한다.
 */
export async function loadCachedGlbInstance(
  url: string,
  loaderFactory?: () => GlbLoaderLike,
): Promise<THREE.Group> {
  const cached = cache.get(url);
  if (cached) {
    hits += 1;
    cache.delete(url);
    cache.set(url, cached);
    return clonePrototypeForInstance(cached);
  }

  const pending = inFlight.get(url);
  if (pending) {
    hits += 1;
    const proto = await pending;
    return clonePrototypeForInstance(proto);
  }

  misses += 1;
  let settledSync = false;
  const requestGeneration = cacheGeneration;

  const loadPromise = new Promise<THREE.Group>((resolve, reject) => {
    const loader: GlbLoaderLike = loaderFactory ? loaderFactory() : new GLTFLoader();
    loader.load(
      url,
      (gltf) => {
        settledSync = true;
        if (requestGeneration !== cacheGeneration) {
          markSharedAssets(gltf.scene);
          disposeObject3D(gltf.scene, { disposeSharedAssets: true });
          reject(new Error('에셋 캐시가 초기화되어 로딩이 취소되었습니다.'));
          return;
        }
        markSharedAssets(gltf.scene);
        storeInLruCache(url, gltf.scene);
        resolve(gltf.scene);
      },
      undefined,
      (error) => {
        settledSync = true;
        reject(error);
      },
    );
  }).finally(() => {
    if (inFlight.get(url) === loadPromise) {
      inFlight.delete(url);
    }
  });

  if (!settledSync) {
    inFlight.set(url, loadPromise);
  }

  const proto = await loadPromise;
  return clonePrototypeForInstance(proto);
}

/**
 * 캐시된 모든 GLB 템플릿을 sharedAsset까지 포함해 완전 해제하고 통계를 초기화한다.
 */
export function clearAssetCache(): void {
  cacheGeneration += 1;
  for (const proto of cache.values()) {
    disposeObject3D(proto, { disposeSharedAssets: true });
  }
  cache.clear();
  inFlight.clear();
  hits = 0;
  misses = 0;
}

/**
 * 현재 에셋 캐시 상태 통계를 반환한다.
 */
export function getAssetCacheStats(): AssetCacheStats {
  return {
    size: cache.size,
    inFlight: inFlight.size,
    hits,
    misses,
  };
}
