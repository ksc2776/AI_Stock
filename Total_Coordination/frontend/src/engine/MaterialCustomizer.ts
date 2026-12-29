import * as THREE from 'three';

export interface PartMaterialOptions {
  colorHex: string;
  roughness?: number;
  metalness?: number;
}

export interface RealisticSkinMaps {
  bumpMap?: THREE.Texture | null;
  roughnessMap?: THREE.Texture | null;
}

export interface DisposeObject3DOptions {
  /** true로 설정하면 userData.externalTexture === true 인 텍스처도 해제한다 (기본값: false) */
  disposeExternalTextures?: boolean;
  /** true로 설정하면 userData.sharedAsset === true 인 공유 캐시 리소스도 해제한다 (기본값: false) */
  disposeSharedAssets?: boolean;
}

const FACE_MESH_PATTERN = /(^face_mesh$|face|head)/i;
const HEAD_BACK_MESH_PATTERN = /head_back/i;
const NON_SKIN_MESH_PATTERN =
  /(^eyes_mesh$|eye|pupil|iris|cornea|sclera|brow|lash|eyelid|teeth|head_back)/i;
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;
const WARM_SSS_SHEEN_COLOR = '#f2b09a';

/**
 * 최초 1회 클론된 머티리얼을 추적해 공유 원본 오염 및 중복 클론을 방지한다.
 */
const clonedMaterials = new WeakSet<THREE.Material>();

/**
 * MeshStandardMaterial -> MeshPhysicalMaterial 업그레이드 결과 캐시 (메시별 중복 생성 방지).
 */
const upgradedPhysicalMaterials = new WeakMap<
  THREE.Material,
  THREE.MeshPhysicalMaterial
>();

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function isValidHexColor(colorHex: string): boolean {
  return HEX_COLOR_PATTERN.test(colorHex);
}

/**
 * 노드가 얼굴/헤드 메이크업 대상 메시인지 판별한다.
 * `head_back_mesh`는 별도 후면/측면 텍스처를 사용하므로 제외한다.
 */
export function isFaceMesh(object: THREE.Object3D): boolean {
  if (HEAD_BACK_MESH_PATTERN.test(object.name)) {
    return false;
  }
  return FACE_MESH_PATTERN.test(object.name);
}

/**
 * 공유 원본 머티리얼을 오염시키지 않도록 최초 1회만 clone하여 반환한다.
 */
export function ensureClonedMaterial<T extends THREE.Material>(material: T): T {
  if (clonedMaterials.has(material)) {
    return material;
  }
  const cloned = material.clone() as T;
  clonedMaterials.add(cloned);
  return cloned;
}

function ensurePhysicalMaterial(material: THREE.Material): THREE.MeshPhysicalMaterial {
  if (material instanceof THREE.MeshPhysicalMaterial) {
    return ensureClonedMaterial(material);
  }
  const existing = upgradedPhysicalMaterials.get(material);
  if (existing) {
    return existing;
  }

  const phys = new THREE.MeshPhysicalMaterial({
    name: material.name,
    side: material.side,
    transparent: material.transparent,
    opacity: material.opacity,
    depthWrite: material.depthWrite,
  });

  if (material instanceof THREE.MeshStandardMaterial) {
    phys.color.copy(material.color);
    phys.roughness = material.roughness;
    phys.metalness = material.metalness;
    phys.map = material.map;
    phys.normalMap = material.normalMap;
    phys.bumpMap = material.bumpMap;
    phys.roughnessMap = material.roughnessMap;
    phys.aoMap = material.aoMap;
    phys.emissive.copy(material.emissive);
    phys.emissiveIntensity = material.emissiveIntensity;
  } else if (material instanceof THREE.MeshBasicMaterial) {
    phys.color.copy(material.color);
    phys.map = material.map;
  }

  clonedMaterials.add(phys);
  upgradedPhysicalMaterials.set(material, phys);
  return phys;
}

function mapMeshMaterials(
  mesh: THREE.Mesh,
  updater: (material: THREE.Material) => THREE.Material,
): void {
  if (Array.isArray(mesh.material)) {
    let changed = false;
    const nextMaterials = mesh.material.map((mat) => {
      const updated = updater(mat);
      if (updated !== mat) {
        changed = true;
      }
      return updated;
    });
    if (changed) {
      mesh.material = nextMaterials;
    }
    return;
  }

  if (mesh.material) {
    const updated = updater(mesh.material);
    if (updated !== mesh.material) {
      mesh.material = updated;
    }
  }
}

function isStandardOrPhysicalMaterial(
  material: THREE.Material,
): material is THREE.MeshStandardMaterial {
  return (
    material instanceof THREE.MeshStandardMaterial ||
    material instanceof THREE.MeshPhysicalMaterial
  );
}

/**
 * 파츠 Object3D 트리의 모든 Mesh 머티리얼에 컬러·러프니스·메탈릭을 실시간 적용한다.
 * 공유 원본 보호를 위해 최초 1회 클론된 MeshStandardMaterial/MeshPhysicalMaterial에 반영한다.
 */
export function applyPartMaterial(
  root: THREE.Object3D,
  options: PartMaterialOptions,
): void {
  const validHex = isValidHexColor(options.colorHex) ? options.colorHex : null;

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) {
      return;
    }

    mapMeshMaterials(node, (rawMaterial) => {
      if (!isStandardOrPhysicalMaterial(rawMaterial)) {
        if (rawMaterial instanceof THREE.MeshBasicMaterial && validHex) {
          const clonedBasic = ensureClonedMaterial(rawMaterial);
          clonedBasic.color.set(validHex);
          return clonedBasic;
        }
        return rawMaterial;
      }

      const material = ensureClonedMaterial(rawMaterial);
      if (validHex) {
        material.color.set(validHex);
      }
      if (typeof options.roughness === 'number') {
        material.roughness = clamp01(options.roughness);
      }
      if (typeof options.metalness === 'number') {
        material.metalness = clamp01(options.metalness);
      }
      return material;
    });
  });
}

/**
 * 아바타 베이스 트리의 피부 톤을 적용한다.
 * `excludeFaceMesh`가 true이면 메이크업 CanvasTexture가 바인딩되는 얼굴 메시는 제외한다.
 */
export function applySkinTone(
  root: THREE.Object3D,
  skinToneHex: string,
  excludeFaceMesh = false,
): void {
  if (!isValidHexColor(skinToneHex)) {
    return;
  }

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) {
      return;
    }
    if (NON_SKIN_MESH_PATTERN.test(node.name)) {
      return;
    }
    if (excludeFaceMesh && isFaceMesh(node)) {
      return;
    }

    mapMeshMaterials(node, (rawMaterial) => {
      if (isStandardOrPhysicalMaterial(rawMaterial)) {
        const material = ensureClonedMaterial(rawMaterial);
        material.color.set(skinToneHex);
        return material;
      }
      if (rawMaterial instanceof THREE.MeshBasicMaterial) {
        const material = ensureClonedMaterial(rawMaterial);
        material.color.set(skinToneHex);
        return material;
      }
      return rawMaterial;
    });
  });
}

/**
 * 피부 대상 메시에 MeshPhysicalMaterial SSS(Subsurface Scattering) 근사 속성과
 * 절차적 미세 피부결 bumpMap/roughnessMap을 적용한다.
 */
export function applyRealisticSkinMaterial(
  root: THREE.Object3D,
  skinToneHex: string,
  maps?: RealisticSkinMaps | null,
  excludeFaceMesh = false,
): void {
  const validHex = isValidHexColor(skinToneHex) ? skinToneHex : null;

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) {
      return;
    }
    if (NON_SKIN_MESH_PATTERN.test(node.name)) {
      return;
    }
    if (excludeFaceMesh && isFaceMesh(node)) {
      return;
    }

    mapMeshMaterials(node, (rawMaterial) => {
      const material = ensurePhysicalMaterial(rawMaterial);
      if (validHex) {
        material.color.set(validHex);
      }
      material.metalness = 0.0;
      material.roughness = 0.56;
      material.sheen = 0.36;
      material.sheenRoughness = 0.68;
      material.sheenColor.set(WARM_SSS_SHEEN_COLOR);
      material.clearcoat = 0.08;
      material.clearcoatRoughness = 0.52;
      material.bumpMap = maps?.bumpMap ?? null;
      material.bumpScale = 0.0024;
      material.roughnessMap = maps?.roughnessMap ?? null;
      material.needsUpdate = true;
      return material;
    });
  });
}

/**
 * 다층 사실적 눈 메시(공막/홍채/각막)에 전용 물리 머티리얼을 적용한다.
 */
export function applyRealisticEyeMaterials(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) {
      return;
    }
    const name = node.name;
    if (/sclera/i.test(name)) {
      mapMeshMaterials(node, (rawMaterial) => {
        const mat = ensurePhysicalMaterial(rawMaterial);
        mat.color.set('#f1ece7');
        mat.metalness = 0.0;
        mat.roughness = 0.24;
        mat.clearcoat = 0.32;
        mat.clearcoatRoughness = 0.14;
        mat.sheen = 0.0;
        mat.needsUpdate = true;
        return mat;
      });
    } else if (/iris/i.test(name)) {
      mapMeshMaterials(node, (rawMaterial) => {
        const mat = ensurePhysicalMaterial(rawMaterial);
        if (!mat.map) {
          mat.color.set('#3a2518');
        }
        mat.metalness = 0.04;
        mat.roughness = 0.18;
        mat.clearcoat = 0.6;
        mat.clearcoatRoughness = 0.08;
        mat.needsUpdate = true;
        return mat;
      });
    } else if (/cornea/i.test(name)) {
      mapMeshMaterials(node, (rawMaterial) => {
        const mat = ensurePhysicalMaterial(rawMaterial);
        mat.color.set('#ffffff');
        mat.transparent = true;
        mat.opacity = 0.16;
        mat.depthWrite = false;
        mat.metalness = 0.0;
        mat.roughness = 0.03;
        mat.clearcoat = 1.0;
        mat.clearcoatRoughness = 0.02;
        mat.reflectivity = 1.0;
        mat.needsUpdate = true;
        return mat;
      });
    }
  });
}

/**
 * `head_back_mesh`에 측면/뒷면 사진 합성 CanvasTexture를 바인딩하거나 해제한다.
 */
export function applyHeadBackTexture(
  root: THREE.Object3D,
  texture: THREE.CanvasTexture | null,
  fallbackSkinToneHex?: string,
): void {
  const validFallback =
    fallbackSkinToneHex && isValidHexColor(fallbackSkinToneHex)
      ? fallbackSkinToneHex
      : null;

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || !HEAD_BACK_MESH_PATTERN.test(node.name)) {
      return;
    }

    mapMeshMaterials(node, (rawMaterial) => {
      if (!isStandardOrPhysicalMaterial(rawMaterial)) {
        return rawMaterial;
      }
      const mat = ensureClonedMaterial(rawMaterial);
      if (texture) {
        mat.map = texture;
        mat.color.set('#ffffff');
      } else {
        mat.map = null;
        if (validFallback) {
          mat.color.set(validFallback);
        }
      }
      mat.needsUpdate = true;
      return mat;
    });
  });
}

export function collectMaterialTextures(material: THREE.Material): THREE.Texture[] {
  const textures: THREE.Texture[] = [];

  const pushIfTexture = (candidate: unknown): void => {
    if (candidate instanceof THREE.Texture) {
      textures.push(candidate);
    }
  };

  if (isStandardOrPhysicalMaterial(material)) {
    pushIfTexture(material.map);
    pushIfTexture(material.normalMap);
    pushIfTexture(material.roughnessMap);
    pushIfTexture(material.metalnessMap);
    pushIfTexture(material.emissiveMap);
    pushIfTexture(material.aoMap);
    pushIfTexture(material.alphaMap);
    pushIfTexture(material.bumpMap);
    pushIfTexture(material.displacementMap);
    pushIfTexture(material.lightMap);
    pushIfTexture(material.envMap);
  }

  if (material instanceof THREE.MeshPhysicalMaterial) {
    pushIfTexture(material.clearcoatMap);
    pushIfTexture(material.clearcoatNormalMap);
    pushIfTexture(material.clearcoatRoughnessMap);
    pushIfTexture(material.sheenColorMap);
    pushIfTexture(material.sheenRoughnessMap);
    pushIfTexture(material.specularColorMap);
    pushIfTexture(material.specularIntensityMap);
    pushIfTexture(material.transmissionMap);
    pushIfTexture(material.thicknessMap);
  }

  // 그 외 머티리얼 타입(MeshBasicMaterial 등)의 텍스처 슬롯도 누락 없이 수집
  for (const value of Object.values(material)) {
    pushIfTexture(value);
  }

  return textures;
}

function isExternalTexture(texture: THREE.Texture): boolean {
  const userData: Record<string, unknown> | undefined = texture.userData;
  return Boolean(userData && userData.externalTexture === true);
}

function isSharedAsset(resource: { userData?: Record<string, unknown> }): boolean {
  const userData: Record<string, unknown> | undefined = resource.userData;
  return Boolean(userData && userData.sharedAsset === true);
}

/**
 * Object3D 트리 내 모든 Mesh/Line/Points의 BufferGeometry, Material(배열 포함),
 * 그리고 모든 텍스처 슬롯(map, normalMap, roughnessMap, metalnessMap, emissiveMap, aoMap, alphaMap 등)을
 * 중복 없이 추적하여 안전하게 `.dispose()` 호출한다.
 * 외부 소유 텍스처(`texture.userData.externalTexture === true`)와
 * 캐시 공유 에셋(`userData.sharedAsset === true`)은 기본적으로 보호한다.
 */
export function disposeObject3D(
  root: THREE.Object3D,
  options: DisposeObject3DOptions = {},
): void {
  const disposeExternalTextures = options.disposeExternalTextures === true;
  const disposeSharedAssets = options.disposeSharedAssets === true;
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedMaterials = new Set<THREE.Material>();
  const disposedTextures = new Set<THREE.Texture>();

  const disposeMaterial = (material: THREE.Material | null | undefined): void => {
    if (!material || disposedMaterials.has(material)) {
      return;
    }
    if (!disposeSharedAssets && isSharedAsset(material)) {
      return;
    }
    disposedMaterials.add(material);

    const textures = collectMaterialTextures(material);
    for (const texture of textures) {
      if (disposedTextures.has(texture)) {
        continue;
      }
      if (!disposeExternalTextures && isExternalTexture(texture)) {
        continue;
      }
      if (!disposeSharedAssets && isSharedAsset(texture)) {
        continue;
      }
      disposedTextures.add(texture);
      texture.dispose();
    }

    material.dispose();
  };

  root.traverse((node) => {
    if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Line ||
      node instanceof THREE.Points
    ) {
      const geometry = node.geometry;
      if (
        geometry instanceof THREE.BufferGeometry &&
        !disposedGeometries.has(geometry) &&
        (disposeSharedAssets || !isSharedAsset(geometry))
      ) {
        disposedGeometries.add(geometry);
        geometry.dispose();
      }

      if (Array.isArray(node.material)) {
        for (const mat of node.material) {
          disposeMaterial(mat);
        }
      } else {
        disposeMaterial(node.material);
      }
      return;
    }

    if (node instanceof THREE.Sprite) {
      disposeMaterial(node.material);
    }
  });
}
