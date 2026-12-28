import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import {
  BASE_AVATAR_URL,
  type AvatarProfile,
  type CatalogItem,
  type MorphWeights,
  type OutfitState,
} from '@contracts/catalog_types';
import { loadCachedGlbInstance } from './AssetCache';
import {
  applyMorphWeightsToObject,
  applySlotAnchorTransform,
  betasToMorphWeights,
  clampMorphWeights,
  interpolateMorphWeights,
  type AttachmentSlot,
} from './MorphBinder';
import {
  applyPartMaterial,
  applySkinTone,
  disposeObject3D,
  ensureClonedMaterial,
  isFaceMesh,
} from './MaterialCustomizer';
import { MakeupCompositor } from './MakeupCompositor';

export interface AvatarRigProps {
  avatar: AvatarProfile;
  outfit: OutfitState;
  catalog: CatalogItem[];
  baseAvatarUrl?: string;
  onLoadingChange?: (isLoading: boolean) => void;
  onError?: (message: string | null) => void;
}

interface ResolvedPartConfig {
  key: string;
  glbUrl: string;
  colorHex: string;
  roughness: number;
  metalness: number;
  supportsMorphs: boolean;
  attachmentSlot?: AttachmentSlot;
}

interface SlotAttachmentEntry {
  object: THREE.Object3D;
  slot: AttachmentSlot;
}

interface EquippedPartProps {
  part: ResolvedPartConfig;
  currentWeightsRef: MutableRefObject<MorphWeights>;
  registerMorphTarget: (key: string, object: THREE.Object3D | null) => void;
  registerSlotAttachment: (key: string, entry: SlotAttachmentEntry | null) => void;
  onLoadStart: () => void;
  onLoadEnd: () => void;
  onLoadError: (message: string) => void;
}

function configureObjectShadows(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      node.castShadow = true;
      node.receiveShadow = true;
    }
  });
}

function formatGlbError(url: string, error: unknown): string {
  if (error instanceof Error && error.message) {
    return `3D 에셋을 불러오지 못했습니다 (${url}): ${error.message}`;
  }
  return `3D 에셋을 불러오지 못했습니다 (${url}).`;
}

function useGlbScene(
  url: string | null,
  onLoadStart: () => void,
  onLoadEnd: () => void,
  onLoadError: (message: string) => void,
): THREE.Group | null {
  const [scene, setScene] = useState<THREE.Group | null>(null);

  useEffect(() => {
    if (!url) {
      setScene(null);
      return;
    }

    let cancelled = false;
    let settled = false;
    let ownedScene: THREE.Group | null = null;

    const settle = (): void => {
      if (!settled) {
        settled = true;
        onLoadEnd();
      }
    };

    onLoadStart();

    void loadCachedGlbInstance(url)
      .then((instance) => {
        if (cancelled) {
          // 비동기 경합으로 늦게 도착한 이전 인스턴스는 즉시 정리 후 폐기
          disposeObject3D(instance);
          settle();
          return;
        }
        ownedScene = instance;
        configureObjectShadows(ownedScene);
        setScene(ownedScene);
        settle();
      })
      .catch((error: unknown) => {
        if (cancelled) {
          settle();
          return;
        }
        settle();
        onLoadError(formatGlbError(url, error));
      });

    return () => {
      cancelled = true;
      settle();
      if (ownedScene) {
        disposeObject3D(ownedScene);
        ownedScene = null;
      }
      setScene(null);
    };
  }, [url, onLoadStart, onLoadEnd, onLoadError]);

  return scene;
}

function EquippedPart({
  part,
  currentWeightsRef,
  registerMorphTarget,
  registerSlotAttachment,
  onLoadStart,
  onLoadEnd,
  onLoadError,
}: EquippedPartProps) {
  const scene = useGlbScene(part.glbUrl, onLoadStart, onLoadEnd, onLoadError);

  useEffect(() => {
    if (!scene) {
      return;
    }
    applyPartMaterial(scene, {
      colorHex: part.colorHex,
      roughness: part.roughness,
      metalness: part.metalness,
    });
  }, [scene, part.colorHex, part.roughness, part.metalness]);

  useEffect(() => {
    if (!scene) {
      registerMorphTarget(part.key, null);
      registerSlotAttachment(part.key, null);
      return;
    }
    if (part.supportsMorphs) {
      registerSlotAttachment(part.key, null);
      applyMorphWeightsToObject(scene, currentWeightsRef.current);
      registerMorphTarget(part.key, scene);
    } else if (part.attachmentSlot) {
      registerMorphTarget(part.key, null);
      applySlotAnchorTransform(scene, part.attachmentSlot, currentWeightsRef.current);
      registerSlotAttachment(part.key, {
        object: scene,
        slot: part.attachmentSlot,
      });
    } else {
      registerMorphTarget(part.key, null);
      registerSlotAttachment(part.key, null);
    }
    return () => {
      registerMorphTarget(part.key, null);
      registerSlotAttachment(part.key, null);
    };
  }, [
    scene,
    part.supportsMorphs,
    part.attachmentSlot,
    part.key,
    registerMorphTarget,
    registerSlotAttachment,
    currentWeightsRef,
  ]);

  if (!scene) {
    return null;
  }

  return <primitive object={scene} />;
}

function bindFaceMakeupTexture(
  root: THREE.Object3D,
  texture: THREE.CanvasTexture,
  lipGlossFactor: number,
): void {
  const faceRoughness = THREE.MathUtils.clamp(
    0.58 - lipGlossFactor * 0.16,
    0.25,
    0.72,
  );

  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh) || !isFaceMesh(node)) {
      return;
    }

    const applyToMaterial = (rawMat: THREE.Material): THREE.Material => {
      if (
        rawMat instanceof THREE.MeshStandardMaterial ||
        rawMat instanceof THREE.MeshPhysicalMaterial
      ) {
        const cloned = ensureClonedMaterial(rawMat);
        cloned.map = texture;
        cloned.color.set('#ffffff');
        cloned.roughness = faceRoughness;
        cloned.needsUpdate = true;
        return cloned;
      }
      if (rawMat instanceof THREE.MeshBasicMaterial) {
        const cloned = ensureClonedMaterial(rawMat);
        cloned.map = texture;
        cloned.color.set('#ffffff');
        cloned.needsUpdate = true;
        return cloned;
      }
      return rawMat;
    };

    if (Array.isArray(node.material)) {
      node.material = node.material.map(applyToMaterial);
    } else if (node.material) {
      node.material = applyToMaterial(node.material);
    }
  });
}

export function AvatarRig({
  avatar,
  outfit,
  catalog,
  baseAvatarUrl = BASE_AVATAR_URL,
  onLoadingChange,
  onError,
}: AvatarRigProps) {
  const onLoadingChangeRef = useRef(onLoadingChange);
  const onErrorRef = useRef(onError);
  const pendingLoadsRef = useRef(0);

  useEffect(() => {
    onLoadingChangeRef.current = onLoadingChange;
  }, [onLoadingChange]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const handleLoadStart = useCallback(() => {
    pendingLoadsRef.current += 1;
    if (pendingLoadsRef.current === 1) {
      onLoadingChangeRef.current?.(true);
    }
  }, []);

  const handleLoadEnd = useCallback(() => {
    pendingLoadsRef.current = Math.max(0, pendingLoadsRef.current - 1);
    if (pendingLoadsRef.current === 0) {
      onLoadingChangeRef.current?.(false);
    }
  }, []);

  const handleLoadError = useCallback((message: string) => {
    onErrorRef.current?.(message);
  }, []);

  // 베이스 아바타 로드
  const baseScene = useGlbScene(
    baseAvatarUrl,
    handleLoadStart,
    handleLoadEnd,
    handleLoadError,
  );

  // 베이스 아바타가 정상 로드되면 이전 에러 초기화
  useEffect(() => {
    if (baseScene) {
      onErrorRef.current?.(null);
    }
  }, [baseScene]);

  // MakeupCompositor 생명주기 (StrictMode 리마운트 안전)
  const [compositor, setCompositor] = useState<MakeupCompositor | null>(null);
  useEffect(() => {
    const instance = new MakeupCompositor(512);
    setCompositor(instance);
    return () => {
      instance.dispose();
      setCompositor(null);
    };
  }, []);

  // 피부 톤 및 얼굴 메이크업 CanvasTexture 바인딩
  useEffect(() => {
    if (!baseScene) {
      return;
    }

    const makeupTexture = compositor
      ? compositor.update(avatar.skinToneHex, outfit.makeup)
      : null;

    applySkinTone(baseScene, avatar.skinToneHex, Boolean(makeupTexture));

    if (makeupTexture && compositor) {
      bindFaceMakeupTexture(
        baseScene,
        makeupTexture,
        compositor.getLipGlossFactor(),
      );
    }
  }, [baseScene, compositor, avatar.skinToneHex, outfit.makeup]);

  // MorphTarget 60fps 보간 상태 및 대상 트리 등록
  const resolvedTargetWeights = useMemo<MorphWeights>(() => {
    if (avatar.morphWeights) {
      return clampMorphWeights(avatar.morphWeights);
    }
    return betasToMorphWeights(avatar.smplxBetas);
  }, [avatar.morphWeights, avatar.smplxBetas]);

  const targetWeightsRef = useRef<MorphWeights>(resolvedTargetWeights);
  const currentWeightsRef = useRef<MorphWeights>({ ...resolvedTargetWeights });
  const morphTargetsRef = useRef<Map<string, THREE.Object3D>>(new Map());
  const slotAttachmentsRef = useRef<Map<string, SlotAttachmentEntry>>(new Map());

  useEffect(() => {
    targetWeightsRef.current = resolvedTargetWeights;
  }, [resolvedTargetWeights]);

  const registerMorphTarget = useCallback(
    (key: string, object: THREE.Object3D | null) => {
      if (object) {
        morphTargetsRef.current.set(key, object);
      } else {
        morphTargetsRef.current.delete(key);
      }
    },
    [],
  );

  const registerSlotAttachment = useCallback(
    (key: string, entry: SlotAttachmentEntry | null) => {
      if (entry) {
        slotAttachmentsRef.current.set(key, entry);
      } else {
        slotAttachmentsRef.current.delete(key);
      }
    },
    [],
  );

  useEffect(() => {
    if (!baseScene) {
      registerMorphTarget('__base_avatar__', null);
      return;
    }
    applyMorphWeightsToObject(baseScene, currentWeightsRef.current);
    registerMorphTarget('__base_avatar__', baseScene);
    return () => {
      registerMorphTarget('__base_avatar__', null);
    };
  }, [baseScene, registerMorphTarget]);

  // 60fps 무할당 MorphTarget 및 슬롯 앵커 동기화 (아바타 + 의상 + 비모프 파츠)
  useFrame((_state, delta) => {
    const clampedDelta = Math.min(Math.max(delta, 0), 0.1);
    const alpha = 1 - Math.exp(-10 * clampedDelta);

    interpolateMorphWeights(
      currentWeightsRef.current,
      targetWeightsRef.current,
      alpha,
      currentWeightsRef.current,
    );

    morphTargetsRef.current.forEach((targetObject) => {
      applyMorphWeightsToObject(targetObject, currentWeightsRef.current);
    });
    slotAttachmentsRef.current.forEach(({ object, slot }) => {
      applySlotAnchorTransform(object, slot, currentWeightsRef.current);
    });
  });

  // 카탈로그 lookup 맵
  const catalogMap = useMemo(() => {
    const map = new Map<string, CatalogItem>();
    for (const item of catalog) {
      map.set(item.id, item);
    }
    return map;
  }, [catalog]);

  // 장착된 5대 카테고리 파츠 목록 해석
  const equippedParts = useMemo<ResolvedPartConfig[]>(() => {
    const list: ResolvedPartConfig[] = [];

    const singleSlots = [
      { key: 'hair', value: outfit.parts.hair },
      { key: 'top', value: outfit.parts.top },
      { key: 'bottom', value: outfit.parts.bottom },
      { key: 'shoes', value: outfit.parts.shoes },
    ] as const;

    for (const slot of singleSlots) {
      if (!slot.value) {
        continue;
      }
      const catalogItem = catalogMap.get(slot.value.itemId);
      if (!catalogItem) {
        continue;
      }
      const attachmentSlot: AttachmentSlot | undefined =
        slot.key === 'hair' ? 'hair' : slot.key === 'shoes' ? 'shoes' : undefined;
      list.push({
        key: `${slot.key}:${catalogItem.id}`,
        glbUrl: catalogItem.glbUrl,
        colorHex: slot.value.colorHex,
        roughness: slot.value.roughness,
        metalness: slot.value.metalness ?? catalogItem.defaultMetalness,
        supportsMorphs: catalogItem.supportsMorphs,
        attachmentSlot,
      });
    }

    for (const accessory of outfit.parts.accessories) {
      const catalogItem = catalogMap.get(accessory.itemId);
      if (!catalogItem) {
        continue;
      }
      list.push({
        key: `accessory:${accessory.slot}:${catalogItem.id}`,
        glbUrl: catalogItem.glbUrl,
        colorHex: accessory.colorHex,
        roughness: accessory.roughness ?? catalogItem.defaultRoughness,
        metalness: accessory.metalness,
        supportsMorphs: catalogItem.supportsMorphs,
        attachmentSlot: accessory.slot,
      });
    }

    return list;
  }, [outfit.parts, catalogMap]);

  return (
    <group name="avatar_rig_root">
      {baseScene ? <primitive object={baseScene} /> : null}
      {equippedParts.map((part) => (
        <EquippedPart
          key={part.key}
          part={part}
          currentWeightsRef={currentWeightsRef}
          registerMorphTarget={registerMorphTarget}
          registerSlotAttachment={registerSlotAttachment}
          onLoadStart={handleLoadStart}
          onLoadEnd={handleLoadEnd}
          onLoadError={handleLoadError}
        />
      ))}
    </group>
  );
}
