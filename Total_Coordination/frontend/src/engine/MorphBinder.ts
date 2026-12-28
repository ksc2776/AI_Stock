import * as THREE from 'three';
import {
  MORPH_TARGET_KEYS,
  type MorphWeights,
  type SmplxBetas,
} from '@contracts/catalog_types';

const BETA_OFFSET = 3.0;
const BETA_RANGE = 6.0;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

/**
 * avatar_schema.json의 x-canonical-mapping 공식과 100% 일치하는
 * SMPL-X 10차원 betas -> 5개 표준 MorphTarget 가중치 변환 함수.
 *
 * - morph_height_scale   = clamp01((beta[0] + 3.0) / 6.0)
 * - morph_chest_scale    = clamp01((beta[1] + 3.0) / 6.0)
 * - morph_waist_scale    = clamp01((beta[2] + 3.0) / 6.0)
 * - morph_hip_scale      = clamp01((beta[3] + 3.0) / 6.0)
 * - morph_shoulder_width = clamp01((beta[4] + 3.0) / 6.0)
 */
export function betasToMorphWeights(betas: SmplxBetas): MorphWeights {
  return {
    morph_height_scale: clamp01((betas[0] + BETA_OFFSET) / BETA_RANGE),
    morph_chest_scale: clamp01((betas[1] + BETA_OFFSET) / BETA_RANGE),
    morph_waist_scale: clamp01((betas[2] + BETA_OFFSET) / BETA_RANGE),
    morph_hip_scale: clamp01((betas[3] + BETA_OFFSET) / BETA_RANGE),
    morph_shoulder_width: clamp01((betas[4] + BETA_OFFSET) / BETA_RANGE),
  };
}

/**
 * 모든 MorphTarget 가중치를 [0, 1] 범위로 안전하게 클램프한다.
 */
export function clampMorphWeights(weights: MorphWeights): MorphWeights {
  return {
    morph_chest_scale: clamp01(weights.morph_chest_scale),
    morph_waist_scale: clamp01(weights.morph_waist_scale),
    morph_hip_scale: clamp01(weights.morph_hip_scale),
    morph_shoulder_width: clamp01(weights.morph_shoulder_width),
    morph_height_scale: clamp01(weights.morph_height_scale),
  };
}

/**
 * 60fps 렌더 루프(useFrame)에서 GC 부담 없이 보간할 수 있도록
 * 선택적 `out` 버퍼를 지원하는 MorphWeights 선형 보간 함수.
 * `out === current` 별칭(in-place 업데이트)을 안전하게 지원한다.
 */
export function interpolateMorphWeights(
  current: MorphWeights,
  target: MorphWeights,
  alpha: number,
  out?: MorphWeights,
): MorphWeights {
  const t = clamp01(alpha);
  const dest: MorphWeights = out ?? {
    morph_chest_scale: 0,
    morph_waist_scale: 0,
    morph_hip_scale: 0,
    morph_shoulder_width: 0,
    morph_height_scale: 0,
  };

  for (const key of MORPH_TARGET_KEYS) {
    const start = clamp01(current[key]);
    const end = clamp01(target[key]);
    dest[key] = clamp01(start + (end - start) * t);
  }

  return dest;
}

export type AttachmentSlot =
  | 'hair'
  | 'earring'
  | 'glasses'
  | 'hat'
  | 'necklace'
  | 'shoes'
  | 'bag';

export const HEIGHT_MORPH_SPAN = 0.14;

export const SLOT_ANCHOR_HEIGHT_M: Readonly<Record<AttachmentSlot, number>> = {
  hair: 1.568,
  hat: 1.568,
  glasses: 1.576,
  earring: 1.552,
  necklace: 1.415,
  bag: 0.88,
  shoes: 0.0,
};

/**
 * 신장 모프 가중치(morph_height_scale)에 따라 비모프 부착 파츠의 수직 오프셋(m)을 계산한다.
 */
export function computeSlotAnchorOffsetY(
  slot: AttachmentSlot,
  morphHeightWeight: number,
): number {
  return HEIGHT_MORPH_SPAN * (clamp01(morphHeightWeight) - 0.5) * SLOT_ANCHOR_HEIGHT_M[slot];
}

/**
 * 비모프 부착 파츠 루트의 Y 좌표를 아바타 신장 모프에 동기화한다.
 */
export function applySlotAnchorTransform(
  root: THREE.Object3D,
  slot: AttachmentSlot,
  weights: MorphWeights,
): void {
  root.position.y = computeSlotAnchorOffsetY(slot, weights.morph_height_scale);
}

/**
 * 대상 Object3D 트리의 모든 Mesh를 순회하며 5개 표준 MorphTarget 키의
 * morphTargetInfluences를 실시간으로 동기화한다.
 * @returns 동기화가 적용된 morph target 슬롯 총 개수
 */
export function applyMorphWeightsToObject(
  root: THREE.Object3D,
  weights: MorphWeights,
): number {
  let appliedTargets = 0;

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) {
      return;
    }

    const dictionary = node.morphTargetDictionary;
    const influences = node.morphTargetInfluences;
    if (!dictionary || !influences) {
      return;
    }

    for (const key of MORPH_TARGET_KEYS) {
      const targetIndex = dictionary[key];
      if (
        typeof targetIndex === 'number' &&
        targetIndex >= 0 &&
        targetIndex < influences.length
      ) {
        influences[targetIndex] = clamp01(weights[key]);
        appliedTargets += 1;
      }
    }
  });

  return appliedTargets;
}
