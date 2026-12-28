import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  DEFAULT_OUTFIT_STATE,
  MORPH_TARGET_KEYS,
  type MakeupState,
  type MorphWeights,
  type SmplxBetas,
} from '@contracts/catalog_types';
import {
  applyMorphWeightsToObject,
  applySlotAnchorTransform,
  betasToMorphWeights,
  clampMorphWeights,
  computeSlotAnchorOffsetY,
  HEIGHT_MORPH_SPAN,
  interpolateMorphWeights,
  SLOT_ANCHOR_HEIGHT_M,
} from '../MorphBinder';
import {
  applyPartMaterial,
  applySkinTone,
  disposeObject3D,
} from '../MaterialCustomizer';
import {
  clearAssetCache,
  getAssetCacheStats,
  loadCachedGlbInstance,
  MAX_CACHE_ENTRIES,
  type GlbLoaderLike,
} from '../AssetCache';
import { MakeupCompositor } from '../MakeupCompositor';

function createMockCanvas2DContext(): CanvasRenderingContext2D {
  const mockGradient: CanvasGradient = {
    addColorStop: vi.fn(),
  };

  const mockCtx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    createRadialGradient: vi.fn(() => mockGradient),
  };

  return mockCtx as unknown as CanvasRenderingContext2D;
}

describe('MorphBinder', () => {
  it('maps neutral, boundary, and out-of-range SMPL-X betas according to avatar_schema.json', () => {
    const neutralBetas: SmplxBetas = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    expect(betasToMorphWeights(neutralBetas)).toEqual({
      morph_height_scale: 0.5,
      morph_chest_scale: 0.5,
      morph_waist_scale: 0.5,
      morph_hip_scale: 0.5,
      morph_shoulder_width: 0.5,
    });

    const minBetas: SmplxBetas = [-3, -3, -3, -3, -3, 0, 0, 0, 0, 0];
    expect(betasToMorphWeights(minBetas)).toEqual({
      morph_height_scale: 0,
      morph_chest_scale: 0,
      morph_waist_scale: 0,
      morph_hip_scale: 0,
      morph_shoulder_width: 0,
    });

    const maxBetas: SmplxBetas = [3, 3, 3, 3, 3, 0, 0, 0, 0, 0];
    expect(betasToMorphWeights(maxBetas)).toEqual({
      morph_height_scale: 1,
      morph_chest_scale: 1,
      morph_waist_scale: 1,
      morph_hip_scale: 1,
      morph_shoulder_width: 1,
    });

    const overflowBetas: SmplxBetas = [-9, 12, 0.12, -0.35, 1.5, 0, 0, 0, 0, 0];
    const weights = betasToMorphWeights(overflowBetas);
    expect(weights.morph_height_scale).toBe(0);
    expect(weights.morph_chest_scale).toBe(1);
    expect(weights.morph_waist_scale).toBeCloseTo((0.12 + 3.0) / 6.0, 6);
    expect(weights.morph_hip_scale).toBeCloseTo((-0.35 + 3.0) / 6.0, 6);
    expect(weights.morph_shoulder_width).toBeCloseTo((1.5 + 3.0) / 6.0, 6);
  });

  it('clamps MorphWeights to [0, 1] including non-finite values', () => {
    const clamped = clampMorphWeights({
      morph_chest_scale: -0.5,
      morph_waist_scale: 1.8,
      morph_hip_scale: Number.NaN,
      morph_shoulder_width: Number.POSITIVE_INFINITY,
      morph_height_scale: 0.42,
    });

    expect(clamped).toEqual({
      morph_chest_scale: 0,
      morph_waist_scale: 1,
      morph_hip_scale: 0,
      morph_shoulder_width: 0,
      morph_height_scale: 0.42,
    });
  });

  it('interpolates MorphWeights with optional zero-allocation out buffer and in-place aliasing', () => {
    const start: MorphWeights = {
      morph_chest_scale: 0.2,
      morph_waist_scale: 0.4,
      morph_hip_scale: 0.0,
      morph_shoulder_width: 0.5,
      morph_height_scale: 0.1,
    };
    const target: MorphWeights = {
      morph_chest_scale: 0.8,
      morph_waist_scale: 0.6,
      morph_hip_scale: 1.0,
      morph_shoulder_width: 0.5,
      morph_height_scale: 0.9,
    };

    const out: MorphWeights = { ...start };
    const returned = interpolateMorphWeights(start, target, 0.5, out);
    expect(returned).toBe(out);
    expect(out.morph_chest_scale).toBeCloseTo(0.5, 6);
    expect(out.morph_waist_scale).toBeCloseTo(0.5, 6);
    expect(out.morph_hip_scale).toBeCloseTo(0.5, 6);
    expect(out.morph_shoulder_width).toBeCloseTo(0.5, 6);
    expect(out.morph_height_scale).toBeCloseTo(0.5, 6);

    // out === current in-place 업데이트 검증
    const inPlaceReturned = interpolateMorphWeights(out, target, 1.0, out);
    expect(inPlaceReturned).toBe(out);
    expect(out).toEqual(target);
  });

  it('applies 5 canonical MorphWeights across all meshes in a synthetic Object3D tree', () => {
    const root = new THREE.Group();

    const bodyGeometry = new THREE.BoxGeometry(1, 1, 1);
    const bodyMaterial = new THREE.MeshStandardMaterial();
    const bodyMesh = new THREE.Mesh(bodyGeometry, bodyMaterial);
    bodyMesh.name = 'body_mesh';
    bodyMesh.morphTargetDictionary = {
      morph_chest_scale: 0,
      morph_waist_scale: 1,
      morph_hip_scale: 2,
      morph_shoulder_width: 3,
      morph_height_scale: 4,
    };
    bodyMesh.morphTargetInfluences = [0, 0, 0, 0, 0];

    const topGeometry = new THREE.BoxGeometry(1, 1, 1);
    const topMaterial = new THREE.MeshStandardMaterial();
    const topMesh = new THREE.Mesh(topGeometry, topMaterial);
    topMesh.name = 'top_mesh';
    topMesh.morphTargetDictionary = {
      morph_chest_scale: 0,
      morph_waist_scale: 1,
      morph_shoulder_width: 2,
      custom_collar: 3,
    };
    topMesh.morphTargetInfluences = [0, 0, 0, 0.77];

    const staticMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial(),
    );
    staticMesh.name = 'static_accessory';

    root.add(bodyMesh, topMesh, staticMesh);

    const targetWeights: MorphWeights = {
      morph_chest_scale: 0.72,
      morph_waist_scale: 0.31,
      morph_hip_scale: 0.64,
      morph_shoulder_width: 0.55,
      morph_height_scale: 1.4, // 클램프되어 1.0이 되어야 함
    };

    const appliedCount = applyMorphWeightsToObject(root, targetWeights);
    expect(appliedCount).toBe(8);
    expect(MORPH_TARGET_KEYS).toHaveLength(5);

    expect(bodyMesh.morphTargetInfluences[0]).toBeCloseTo(0.72, 6);
    expect(bodyMesh.morphTargetInfluences[1]).toBeCloseTo(0.31, 6);
    expect(bodyMesh.morphTargetInfluences[2]).toBeCloseTo(0.64, 6);
    expect(bodyMesh.morphTargetInfluences[3]).toBeCloseTo(0.55, 6);
    expect(bodyMesh.morphTargetInfluences[4]).toBe(1.0);

    expect(topMesh.morphTargetInfluences[0]).toBeCloseTo(0.72, 6);
    expect(topMesh.morphTargetInfluences[1]).toBeCloseTo(0.31, 6);
    expect(topMesh.morphTargetInfluences[2]).toBeCloseTo(0.55, 6);
    // 비표준 모프 타깃은 건드리지 않음
    expect(topMesh.morphTargetInfluences[3]).toBeCloseTo(0.77, 6);

    disposeObject3D(root);
  });
});

describe('MaterialCustomizer & disposeObject3D', () => {
  it('clones shared materials once without mutating originals and updates color/roughness/metalness', () => {
    const sharedOriginal = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.5,
      metalness: 0.1,
    });
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.Mesh(geometry, sharedOriginal);

    applyPartMaterial(mesh, {
      colorHex: '#1F2937',
      roughness: 0.75,
      metalness: 0.25,
    });

    // 공유 원본 오염 방지 검증
    expect(sharedOriginal.color.getHexString()).toBe('ffffff');
    expect(sharedOriginal.roughness).toBe(0.5);
    expect(sharedOriginal.metalness).toBe(0.1);

    const firstCloned = mesh.material;
    expect(firstCloned).not.toBe(sharedOriginal);
    expect(firstCloned).toBeInstanceOf(THREE.MeshStandardMaterial);
    if (firstCloned instanceof THREE.MeshStandardMaterial) {
      expect(firstCloned.color.getHexString()).toBe('1f2937');
      expect(firstCloned.roughness).toBeCloseTo(0.75, 6);
      expect(firstCloned.metalness).toBeCloseTo(0.25, 6);
    }

    // 두 번째 호출에서는 중복 클론 없이 기존 클론 머티리얼을 재사용
    applyPartMaterial(mesh, {
      colorHex: '#D4AF37',
      roughness: 0.2,
      metalness: 0.9,
    });
    expect(mesh.material).toBe(firstCloned);
    if (mesh.material instanceof THREE.MeshStandardMaterial) {
      expect(mesh.material.color.getHexString()).toBe('d4af37');
      expect(mesh.material.roughness).toBeCloseTo(0.2, 6);
      expect(mesh.material.metalness).toBeCloseTo(0.9, 6);
    }

    const origMatDispose = vi.spyOn(sharedOriginal, 'dispose');
    const clonedMatDispose = vi.spyOn(
      mesh.material as THREE.Material,
      'dispose',
    );
    const geoDispose = vi.spyOn(geometry, 'dispose');

    disposeObject3D(mesh);

    expect(geoDispose).toHaveBeenCalledTimes(1);
    expect(clonedMatDispose).toHaveBeenCalledTimes(1);
    expect(origMatDispose).toHaveBeenCalledTimes(0);

    sharedOriginal.dispose();
  });

  it('applies skin tone with optional face mesh exclusion', () => {
    const root = new THREE.Group();
    const bodyMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: '#ffffff' }),
    );
    bodyMesh.name = 'body_mesh';

    const faceMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.2),
      new THREE.MeshStandardMaterial({ color: '#ffffff' }),
    );
    faceMesh.name = 'face_mesh';

    const eyesMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.05),
      new THREE.MeshStandardMaterial({ color: '#111111' }),
    );
    eyesMesh.name = 'eyes_mesh';

    root.add(bodyMesh, faceMesh, eyesMesh);

    applySkinTone(root, '#E8C3A9', true);
    expect((bodyMesh.material as THREE.MeshStandardMaterial).color.getHexString()).toBe(
      'e8c3a9',
    );
    expect((faceMesh.material as THREE.MeshStandardMaterial).color.getHexString()).toBe(
      'ffffff',
    );
    expect((eyesMesh.material as THREE.MeshStandardMaterial).color.getHexString()).toBe(
      '111111',
    );

    applySkinTone(root, '#C99778', false);
    expect((faceMesh.material as THREE.MeshStandardMaterial).color.getHexString()).toBe(
      'c99778',
    );
    expect((eyesMesh.material as THREE.MeshStandardMaterial).color.getHexString()).toBe(
      '111111',
    );

    disposeObject3D(root);
  });

  it('disposes geometries, material arrays, and all 7 texture slots exactly once while protecting external textures', () => {
    const root = new THREE.Group();

    const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
    const uniqueGeo = new THREE.SphereGeometry(0.5);

    const mapTex = new THREE.Texture();
    const normalTex = new THREE.Texture();
    const roughnessTex = new THREE.Texture();
    const metalnessTex = new THREE.Texture();
    const emissiveTex = new THREE.Texture();
    const aoTex = new THREE.Texture();
    const alphaTex = new THREE.Texture();
    const externalTex = new THREE.Texture();
    externalTex.userData = { externalTexture: true };

    const matA = new THREE.MeshStandardMaterial({
      map: mapTex,
      normalMap: normalTex,
      roughnessMap: roughnessTex,
      metalnessMap: metalnessTex,
    });
    const matB = new THREE.MeshStandardMaterial({
      map: mapTex, // matA와 중복 공유 텍스처
      emissiveMap: emissiveTex,
      aoMap: aoTex,
      alphaMap: alphaTex,
    });
    const faceMat = new THREE.MeshStandardMaterial({
      map: externalTex,
    });

    const mesh1 = new THREE.Mesh(sharedGeo, [matA, matB]);
    const mesh2 = new THREE.Mesh(sharedGeo, matA);
    const mesh3 = new THREE.Mesh(uniqueGeo, faceMat);
    root.add(mesh1, mesh2, mesh3);

    const spies = {
      sharedGeo: vi.spyOn(sharedGeo, 'dispose'),
      uniqueGeo: vi.spyOn(uniqueGeo, 'dispose'),
      matA: vi.spyOn(matA, 'dispose'),
      matB: vi.spyOn(matB, 'dispose'),
      faceMat: vi.spyOn(faceMat, 'dispose'),
      mapTex: vi.spyOn(mapTex, 'dispose'),
      normalTex: vi.spyOn(normalTex, 'dispose'),
      roughnessTex: vi.spyOn(roughnessTex, 'dispose'),
      metalnessTex: vi.spyOn(metalnessTex, 'dispose'),
      emissiveTex: vi.spyOn(emissiveTex, 'dispose'),
      aoTex: vi.spyOn(aoTex, 'dispose'),
      alphaTex: vi.spyOn(alphaTex, 'dispose'),
      externalTex: vi.spyOn(externalTex, 'dispose'),
    };

    disposeObject3D(root);

    expect(spies.sharedGeo).toHaveBeenCalledTimes(1);
    expect(spies.uniqueGeo).toHaveBeenCalledTimes(1);
    expect(spies.matA).toHaveBeenCalledTimes(1);
    expect(spies.matB).toHaveBeenCalledTimes(1);
    expect(spies.faceMat).toHaveBeenCalledTimes(1);
    expect(spies.mapTex).toHaveBeenCalledTimes(1);
    expect(spies.normalTex).toHaveBeenCalledTimes(1);
    expect(spies.roughnessTex).toHaveBeenCalledTimes(1);
    expect(spies.metalnessTex).toHaveBeenCalledTimes(1);
    expect(spies.emissiveTex).toHaveBeenCalledTimes(1);
    expect(spies.aoTex).toHaveBeenCalledTimes(1);
    expect(spies.alphaTex).toHaveBeenCalledTimes(1);
    // 외부 소유 CanvasTexture는 기본 옵션에서 보호됨
    expect(spies.externalTex).toHaveBeenCalledTimes(0);

    // disposeExternalTextures: true 옵션 지정 시 외부 텍스처도 명시적 해제
    disposeObject3D(mesh3, { disposeExternalTextures: true });
    expect(spies.externalTex).toHaveBeenCalledTimes(1);
  });

  it('protects sharedAsset resources by default and disposes them when disposeSharedAssets is true', () => {
    const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
    sharedGeo.userData = { sharedAsset: true };
    const sharedTex = new THREE.Texture();
    sharedTex.userData = { sharedAsset: true };
    const sharedMat = new THREE.MeshStandardMaterial({ map: sharedTex });
    sharedMat.userData = { sharedAsset: true };
    const mesh = new THREE.Mesh(sharedGeo, sharedMat);

    const geoSpy = vi.spyOn(sharedGeo, 'dispose');
    const matSpy = vi.spyOn(sharedMat, 'dispose');
    const texSpy = vi.spyOn(sharedTex, 'dispose');

    disposeObject3D(mesh);
    expect(geoSpy).not.toHaveBeenCalled();
    expect(matSpy).not.toHaveBeenCalled();
    expect(texSpy).not.toHaveBeenCalled();

    disposeObject3D(mesh, { disposeSharedAssets: true });
    expect(geoSpy).toHaveBeenCalledTimes(1);
    expect(matSpy).toHaveBeenCalledTimes(1);
    expect(texSpy).toHaveBeenCalledTimes(1);
  });
});

describe('AssetCache', () => {
  afterEach(() => {
    clearAssetCache();
  });

  function createSyntheticGlbScene(label: string) {
    const group = new THREE.Group();
    group.name = label;
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const texture = new THREE.Texture();
    const material = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      map: texture,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `${label}_mesh`;
    group.add(mesh);
    return { group, geometry, material, texture, mesh };
  }

  it('caches GLB prototypes, deduplicates in-flight loads, and isolates instance materials', async () => {
    clearAssetCache();
    let loaderCalls = 0;
    const created = createSyntheticGlbScene('blazer');

    const loaderFactory = (): GlbLoaderLike => ({
      load: (_url, onLoad) => {
        loaderCalls += 1;
        setTimeout(() => onLoad({ scene: created.group }), 5);
      },
    });

    // 동시 3회 in-flight 병합 검증
    const [inst1, inst2, inst3] = await Promise.all([
      loadCachedGlbInstance('/assets/top_blazer_01.glb', loaderFactory),
      loadCachedGlbInstance('/assets/top_blazer_01.glb', loaderFactory),
      loadCachedGlbInstance('/assets/top_blazer_01.glb', loaderFactory),
    ]);

    expect(loaderCalls).toBe(1);
    expect(inst1).not.toBe(inst2);
    expect(inst2).not.toBe(inst3);
    expect(getAssetCacheStats()).toEqual({
      size: 1,
      inFlight: 0,
      hits: 2,
      misses: 1,
    });

    // 캐시 히트 검증
    const inst4 = await loadCachedGlbInstance('/assets/top_blazer_01.glb', loaderFactory);
    expect(loaderCalls).toBe(1);
    expect(getAssetCacheStats().hits).toBe(3);

    // 인스턴스별 머티리얼 격리 검증
    applyPartMaterial(inst1, { colorHex: '#112233', roughness: 0.2, metalness: 0.8 });
    const mesh1 = inst1.children[0] as THREE.Mesh;
    const mesh2 = inst2.children[0] as THREE.Mesh;
    expect((mesh1.material as THREE.MeshStandardMaterial).color.getHexString()).toBe('112233');
    expect((mesh2.material as THREE.MeshStandardMaterial).color.getHexString()).toBe('ffffff');
    expect(created.material.color.getHexString()).toBe('ffffff');

    // 인스턴스1 해제 시 클론 머티리얼만 해제되고 공유 Geometry/Texture는 유지
    const geoSpy = vi.spyOn(created.geometry, 'dispose');
    const texSpy = vi.spyOn(created.texture, 'dispose');
    const mat1Spy = vi.spyOn(mesh1.material as THREE.Material, 'dispose');

    disposeObject3D(inst1);
    expect(mat1Spy).toHaveBeenCalledTimes(1);
    expect(geoSpy).not.toHaveBeenCalled();
    expect(texSpy).not.toHaveBeenCalled();

    disposeObject3D(inst2);
    disposeObject3D(inst3);
    disposeObject3D(inst4);
  });

  it('evicts the least recently used entry when exceeding MAX_CACHE_ENTRIES and clears cleanly', async () => {
    clearAssetCache();
    const scenes = Array.from({ length: MAX_CACHE_ENTRIES + 1 }, (_, i) =>
      createSyntheticGlbScene(`part_${i}`),
    );
    const oldestGeoSpy = vi.spyOn(scenes[0].geometry, 'dispose');
    const oldestMatSpy = vi.spyOn(scenes[0].material, 'dispose');
    const oldestTexSpy = vi.spyOn(scenes[0].texture, 'dispose');

    for (let i = 0; i < MAX_CACHE_ENTRIES; i += 1) {
      await loadCachedGlbInstance(`/assets/part_${i}.glb`, () => ({
        load: (_url, onLoad) => onLoad({ scene: scenes[i].group }),
      }));
    }
    expect(getAssetCacheStats().size).toBe(MAX_CACHE_ENTRIES);
    expect(oldestGeoSpy).not.toHaveBeenCalled();

    // 17번째 로드 시 가장 오래된 0번 엔트리 축출 및 sharedAsset 해제
    await loadCachedGlbInstance(`/assets/part_${MAX_CACHE_ENTRIES}.glb`, () => ({
      load: (_url, onLoad) => onLoad({ scene: scenes[MAX_CACHE_ENTRIES].group }),
    }));
    expect(getAssetCacheStats().size).toBe(MAX_CACHE_ENTRIES);
    expect(oldestGeoSpy).toHaveBeenCalledTimes(1);
    expect(oldestMatSpy).toHaveBeenCalledTimes(1);
    expect(oldestTexSpy).toHaveBeenCalledTimes(1);

    const secondGeoSpy = vi.spyOn(scenes[1].geometry, 'dispose');
    clearAssetCache();
    expect(secondGeoSpy).toHaveBeenCalledTimes(1);
    expect(getAssetCacheStats()).toEqual({
      size: 0,
      inFlight: 0,
      hits: 0,
      misses: 0,
    });
  });

  it('ignores stale in-flight completions after clearAssetCache() and disposes stale resources', async () => {
    clearAssetCache();
    const stale = createSyntheticGlbScene('stale_glb');
    const fresh = createSyntheticGlbScene('fresh_glb');

    const staleGeoSpy = vi.spyOn(stale.geometry, 'dispose');
    const staleMatSpy = vi.spyOn(stale.material, 'dispose');
    const staleTexSpy = vi.spyOn(stale.texture, 'dispose');

    const staleLoadHolder: {
      callback?: (gltf: { scene: THREE.Group }) => void;
    } = {};
    const stalePromise = loadCachedGlbInstance('/assets/race.glb', () => ({
      load: (_url, onLoad) => {
        staleLoadHolder.callback = onLoad;
      },
    }));

    expect(getAssetCacheStats().inFlight).toBe(1);

    clearAssetCache();
    expect(getAssetCacheStats()).toEqual({
      size: 0,
      inFlight: 0,
      hits: 0,
      misses: 0,
    });

    if (!staleLoadHolder.callback) {
      throw new Error('Expected stale loader callback to be captured');
    }
    staleLoadHolder.callback({ scene: stale.group });

    await expect(stalePromise).rejects.toThrow(/초기화/);
    expect(getAssetCacheStats().size).toBe(0);
    expect(staleGeoSpy).toHaveBeenCalledTimes(1);
    expect(staleMatSpy).toHaveBeenCalledTimes(1);
    expect(staleTexSpy).toHaveBeenCalledTimes(1);

    const freshInstance = await loadCachedGlbInstance('/assets/race.glb', () => ({
      load: (_url, onLoad) => onLoad({ scene: fresh.group }),
    }));
    expect(getAssetCacheStats().size).toBe(1);
    expect(freshInstance.name).toBe('fresh_glb');
    disposeObject3D(freshInstance);
  });
});

describe('SlotAnchor synchronization', () => {
  it('computes slot anchor Y offset and applies it to non-morph parts', () => {
    expect(computeSlotAnchorOffsetY('hair', 0.5)).toBe(0);
    expect(computeSlotAnchorOffsetY('shoes', 1.0)).toBe(0);
    expect(computeSlotAnchorOffsetY('glasses', 1.0)).toBeCloseTo(
      HEIGHT_MORPH_SPAN * 0.5 * SLOT_ANCHOR_HEIGHT_M.glasses,
      6,
    );

    const group = new THREE.Group();
    applySlotAnchorTransform(group, 'necklace', {
      morph_chest_scale: 0.5,
      morph_waist_scale: 0.5,
      morph_hip_scale: 0.5,
      morph_shoulder_width: 0.5,
      morph_height_scale: 0.8,
    });
    expect(group.position.y).toBeCloseTo(
      HEIGHT_MORPH_SPAN * 0.3 * SLOT_ANCHOR_HEIGHT_M.necklace,
      6,
    );
  });
});

describe('MakeupCompositor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('handles null 2D canvas context safely in jsdom/headless environments', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    const compositor = new MakeupCompositor(512);
    expect(compositor.getTexture()).toBeNull();

    const makeup: MakeupState = {
      ...DEFAULT_OUTFIT_STATE.makeup,
      lip: { colorHex: '#C85A66', opacity: 0.8, gloss: 0.5 },
    };

    const texture = compositor.update('#E8C3A9', makeup);
    expect(texture).toBeNull();
    expect(compositor.getLipGlossFactor()).toBeCloseTo(0.4, 6);

    // idempotent dispose
    expect(() => compositor.dispose()).not.toThrow();
    expect(() => compositor.dispose()).not.toThrow();
  });

  it('creates SRGB flipY=false CanvasTexture, reuses it across updates, and disposes cleanly', () => {
    const mockCtx = createMockCanvas2DContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (contextId: string) => {
        if (contextId === '2d') {
          return mockCtx as unknown as ReturnType<
            HTMLCanvasElement['getContext']
          >;
        }
        return null;
      },
    );

    const compositor = new MakeupCompositor(512);
    const initialTexture = compositor.getTexture();
    expect(initialTexture).toBeInstanceOf(THREE.CanvasTexture);
    if (!initialTexture) {
      throw new Error('Expected CanvasTexture to be created');
    }

    expect(initialTexture.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(initialTexture.flipY).toBe(false);
    expect(initialTexture.userData.externalTexture).toBe(true);

    const updated1 = compositor.update('#E8C3A9', DEFAULT_OUTFIT_STATE.makeup);
    const updated2 = compositor.update('#D9B193', {
      ...DEFAULT_OUTFIT_STATE.makeup,
      lip: { colorHex: '#B83248', opacity: 0.9, gloss: 0.8 },
    });

    // 매 업데이트마다 텍스처를 재생성하지 않고 동일 인스턴스 재사용
    expect(updated1).toBe(initialTexture);
    expect(updated2).toBe(initialTexture);
    expect(compositor.getRedrawCount()).toBe(2);
    expect(compositor.getLipGlossFactor()).toBeCloseTo(0.72, 6);
    expect(mockCtx.fillRect).toHaveBeenCalled();
    expect(mockCtx.ellipse).toHaveBeenCalled();

    // 동일 입력 반복 시 더티-키 캐시 적중으로 재그리기 생략
    const fillRectCallsBefore = (mockCtx.fillRect as ReturnType<typeof vi.fn>).mock.calls.length;
    const updatedDuplicate = compositor.update('#D9B193', {
      ...DEFAULT_OUTFIT_STATE.makeup,
      lip: { colorHex: '#B83248', opacity: 0.9, gloss: 0.8 },
    });
    expect(updatedDuplicate).toBe(initialTexture);
    expect(compositor.getRedrawCount()).toBe(2);
    expect((mockCtx.fillRect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      fillRectCallsBefore,
    );

    const textureDisposeSpy = vi.spyOn(initialTexture, 'dispose');
    compositor.dispose();
    compositor.dispose();

    expect(textureDisposeSpy).toHaveBeenCalledTimes(1);
    expect(compositor.getTexture()).toBeNull();
    expect(compositor.update('#E8C3A9', DEFAULT_OUTFIT_STATE.makeup)).toBeNull();
  });
});
