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
  applyHeadBackTexture,
  applyPartMaterial,
  applyRealisticEyeMaterials,
  applyRealisticSkinMaterial,
  applySkinTone,
  disposeObject3D,
  ensureClonedMaterial,
  isFaceMesh,
  type RealisticSkinMaps,
} from './MaterialCustomizer';
import { MakeupCompositor } from './MakeupCompositor';
import {
  buildFrontFacePhotoCanvas,
  buildHeadBackTexture,
  createProceduralSkinMaps,
  isSafeHttpsGlbUrl,
  loadPhotoImage,
  type MultiViewPhotoInput,
  type ProceduralSkinMaps,
} from './PhotoTextureMapper';

export interface AvatarRigProps {
  avatar: AvatarProfile;
  outfit: OutfitState;
  catalog: CatalogItem[];
  baseAvatarUrl?: string;
  photoTextures?: MultiViewPhotoInput | null;
  livingMotionEnabled?: boolean;
  customAvatarGlbUrl?: string | null;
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

interface BlinkRigState {
  blinkMeshes: THREE.Mesh[];
  eyelidFallbackMeshes: Array<{ mesh: THREE.Mesh; baseScaleY: number }>;
  nextBlinkAt: number;
  blinkStartAt: number | null;
  blinkDuration: number;
}

interface LivingMotionState {
  elapsed: number;
  headMeshes: Array<{ mesh: THREE.Object3D; baseRotX: number; baseRotY: number }>;
  blink: BlinkRigState;
}

function randomNextBlinkDelay(): number {
  return 3.5 + Math.random() * 2.5;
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
  fallbackUrl?: string,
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

    const loadTarget = (targetUrl: string, allowFallback: boolean): void => {
      void loadCachedGlbInstance(targetUrl)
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
          if (allowFallback && fallbackUrl && fallbackUrl !== targetUrl) {
            loadTarget(fallbackUrl, false);
            return;
          }
          settle();
          onLoadError(formatGlbError(targetUrl, error));
        });
    };

    onLoadStart();
    loadTarget(url, Boolean(fallbackUrl && fallbackUrl !== url));

    return () => {
      cancelled = true;
      settle();
      if (ownedScene) {
        disposeObject3D(ownedScene);
        ownedScene = null;
      }
      setScene(null);
    };
  }, [url, fallbackUrl, onLoadStart, onLoadEnd, onLoadError]);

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
}: {
  part: ResolvedPartConfig;
  currentWeightsRef: MutableRefObject<MorphWeights>;
  registerMorphTarget: (key: string, object: THREE.Object3D | null) => void;
  registerSlotAttachment: (key: string, entry: SlotAttachmentEntry | null) => void;
  onLoadStart: () => void;
  onLoadEnd: () => void;
  onLoadError: (message: string) => void;
}) {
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
  skinMaps: RealisticSkinMaps | null,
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
      if (rawMat instanceof THREE.MeshPhysicalMaterial) {
        const cloned = ensureClonedMaterial(rawMat);
        cloned.map = texture;
        cloned.color.set('#ffffff');
        cloned.roughness = faceRoughness;
        cloned.metalness = 0.0;
        cloned.sheen = 0.34;
        cloned.sheenRoughness = 0.68;
        cloned.sheenColor.set('#f2b09a');
        cloned.clearcoat = THREE.MathUtils.clamp(0.08 + lipGlossFactor * 0.12, 0.08, 0.24);
        cloned.clearcoatRoughness = 0.48;
        if (skinMaps?.bumpMap) {
          cloned.bumpMap = skinMaps.bumpMap;
          cloned.bumpScale = 0.002;
        }
        if (skinMaps?.roughnessMap) {
          cloned.roughnessMap = skinMaps.roughnessMap;
        }
        cloned.needsUpdate = true;
        return cloned;
      }
      if (rawMat instanceof THREE.MeshStandardMaterial) {
        const cloned = ensureClonedMaterial(rawMat);
        cloned.map = texture;
        cloned.color.set('#ffffff');
        cloned.roughness = faceRoughness;
        if (skinMaps?.bumpMap) {
          cloned.bumpMap = skinMaps.bumpMap;
          cloned.bumpScale = 0.002;
        }
        if (skinMaps?.roughnessMap) {
          cloned.roughnessMap = skinMaps.roughnessMap;
        }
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

function collectLivingMotionTargets(root: THREE.Object3D): LivingMotionState {
  const blinkMeshes: THREE.Mesh[] = [];
  const eyelidFallbackMeshes: Array<{ mesh: THREE.Mesh; baseScaleY: number }> = [];
  const headMeshes: Array<{ mesh: THREE.Object3D; baseRotX: number; baseRotY: number }> = [];

  root.traverse((node) => {
    if (node instanceof THREE.Mesh) {
      const dict = node.morphTargetDictionary;
      if (dict && typeof dict.morph_blink === 'number' && node.morphTargetInfluences) {
        blinkMeshes.push(node);
      } else if (/eyelid/i.test(node.name)) {
        eyelidFallbackMeshes.push({ mesh: node, baseScaleY: node.scale.y });
      }
      if (
        /^(face_mesh|head_back_mesh|eyes_sclera_mesh|eyes_iris_mesh|eyes_cornea_mesh|eyelids_mesh|eyebrows_mesh|eyelashes_mesh)$/i.test(
          node.name,
        )
      ) {
        headMeshes.push({
          mesh: node,
          baseRotX: node.rotation.x,
          baseRotY: node.rotation.y,
        });
      }
    }
  });

  return {
    elapsed: 0,
    headMeshes,
    blink: {
      blinkMeshes,
      eyelidFallbackMeshes,
      nextBlinkAt: randomNextBlinkDelay(),
      blinkStartAt: null,
      blinkDuration: 0.16,
    },
  };
}

export function AvatarRig({
  avatar,
  outfit,
  catalog,
  baseAvatarUrl = BASE_AVATAR_URL,
  photoTextures,
  livingMotionEnabled = true,
  customAvatarGlbUrl,
  onLoadingChange,
  onError,
}: AvatarRigProps) {
  const rootGroupRef = useRef<THREE.Group>(null);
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

  // 외부 커스텀 GLB URL은 https:// 퍼블릭 호스트만 허용하고 실패 시 baseAvatarUrl 폴백
  const resolvedAvatarUrl = useMemo(() => {
    if (customAvatarGlbUrl && isSafeHttpsGlbUrl(customAvatarGlbUrl)) {
      return customAvatarGlbUrl;
    }
    return baseAvatarUrl;
  }, [customAvatarGlbUrl, baseAvatarUrl]);

  // 베이스 아바타 로드
  const baseScene = useGlbScene(
    resolvedAvatarUrl,
    handleLoadStart,
    handleLoadEnd,
    handleLoadError,
    baseAvatarUrl,
  );

  // 베이스 아바타가 정상 로드되면 이전 에러 초기화 + 다층 눈 머티리얼 적용
  useEffect(() => {
    if (baseScene) {
      applyRealisticEyeMaterials(baseScene);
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

  // 절차적 피부 미세결·모공 bumpMap/roughnessMap 생명주기
  const [skinMaps, setSkinMaps] = useState<ProceduralSkinMaps | null>(null);
  useEffect(() => {
    const maps = createProceduralSkinMaps(256);
    setSkinMaps(maps);
    return () => {
      maps.dispose();
      setSkinMaps(null);
    };
  }, []);

  // 3면 사진 비동기 합성 상태 (정면 캔버스 + 후면/측면 텍스처)
  const [frontPhotoState, setFrontPhotoState] = useState<{
    canvas: HTMLCanvasElement | null;
    version: number;
  }>({ canvas: null, version: 0 });
  const headBackTextureRef = useRef<THREE.CanvasTexture | null>(null);

  const frontUrl = photoTextures?.frontUrl ?? null;
  const sideUrl = photoTextures?.sideUrl ?? null;
  const backUrl = photoTextures?.backUrl ?? null;
  const adjOffsetX = photoTextures?.adjustments.offsetX ?? 0;
  const adjOffsetY = photoTextures?.adjustments.offsetY ?? 0;
  const adjScale = photoTextures?.adjustments.scale ?? 1.0;
  const adjBlendStrength = photoTextures?.adjustments.blendStrength ?? 0.88;
  const adjMatchSkinTone = photoTextures?.adjustments.matchSkinTone ?? true;

  useEffect(() => {
    let cancelled = false;
    const adjustments = {
      offsetX: adjOffsetX,
      offsetY: adjOffsetY,
      scale: adjScale,
      blendStrength: adjBlendStrength,
      matchSkinTone: adjMatchSkinTone,
    };

    const runSynthesis = async (): Promise<void> => {
      const [frontImg, sideImg, backImg] = await Promise.all([
        loadPhotoImage(frontUrl),
        loadPhotoImage(sideUrl),
        loadPhotoImage(backUrl),
      ]);

      if (cancelled) {
        return;
      }

      const nextFrontCanvas = buildFrontFacePhotoCanvas(
        frontImg,
        avatar.skinToneHex,
        adjustments,
        512,
      );
      setFrontPhotoState((prev) => ({
        canvas: nextFrontCanvas,
        version: prev.version + 1,
      }));

      const nextHeadBackTex = buildHeadBackTexture(
        sideImg,
        backImg,
        avatar.skinToneHex,
        adjustments,
        512,
      );

      if (headBackTextureRef.current && headBackTextureRef.current !== nextHeadBackTex) {
        headBackTextureRef.current.dispose();
      }
      headBackTextureRef.current = nextHeadBackTex;

      if (baseScene) {
        applyHeadBackTexture(baseScene, nextHeadBackTex, avatar.skinToneHex);
      }
    };

    void runSynthesis();

    return () => {
      cancelled = true;
    };
  }, [
    baseScene,
    frontUrl,
    sideUrl,
    backUrl,
    adjOffsetX,
    adjOffsetY,
    adjScale,
    adjBlendStrength,
    adjMatchSkinTone,
    avatar.skinToneHex,
  ]);

  useEffect(() => {
    return () => {
      if (headBackTextureRef.current) {
        headBackTextureRef.current.dispose();
        headBackTextureRef.current = null;
      }
    };
  }, []);

  // 피부 톤(SSS 물리 머티리얼) 및 얼굴 메이크업 CanvasTexture 바인딩
  useEffect(() => {
    if (!baseScene) {
      return;
    }

    const makeupTexture = compositor
      ? compositor.update(
          avatar.skinToneHex,
          outfit.makeup,
          frontPhotoState.canvas,
          frontPhotoState.version,
        )
      : null;

    applySkinTone(baseScene, avatar.skinToneHex, Boolean(makeupTexture));
    applyRealisticSkinMaterial(
      baseScene,
      avatar.skinToneHex,
      skinMaps,
      Boolean(makeupTexture),
    );
    applyRealisticEyeMaterials(baseScene);

    if (makeupTexture && compositor) {
      bindFaceMakeupTexture(
        baseScene,
        makeupTexture,
        compositor.getLipGlossFactor(),
        skinMaps,
      );
    }

    applyHeadBackTexture(
      baseScene,
      headBackTextureRef.current,
      avatar.skinToneHex,
    );
  }, [
    baseScene,
    compositor,
    skinMaps,
    avatar.skinToneHex,
    outfit.makeup,
    frontPhotoState,
  ]);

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
  const livingMotionRef = useRef<LivingMotionState | null>(null);

  useEffect(() => {
    targetWeightsRef.current = resolvedTargetWeights;
  }, [resolvedTargetWeights]);

  useEffect(() => {
    if (!baseScene) {
      livingMotionRef.current = null;
      return;
    }
    livingMotionRef.current = collectLivingMotionTargets(baseScene);
    return () => {
      livingMotionRef.current = null;
    };
  }, [baseScene]);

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

  // 60fps 무할당 MorphTarget + 슬롯 앵커 + 생동감 애니메이션(호흡/눈 깜빡임/미세 회전)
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

    const rootGroup = rootGroupRef.current;
    const motion = livingMotionRef.current;
    if (!rootGroup || !motion) {
      return;
    }

    if (!livingMotionEnabled) {
      rootGroup.position.x = THREE.MathUtils.lerp(rootGroup.position.x, 0, alpha);
      rootGroup.position.y = THREE.MathUtils.lerp(rootGroup.position.y, 0, alpha);
      rootGroup.rotation.y = THREE.MathUtils.lerp(rootGroup.rotation.y, 0, alpha);
      rootGroup.scale.set(1, 1, 1);

      for (const h of motion.headMeshes) {
        h.mesh.rotation.x = h.baseRotX;
        h.mesh.rotation.y = h.baseRotY;
      }
      for (const bm of motion.blink.blinkMeshes) {
        const idx = bm.morphTargetDictionary?.morph_blink;
        if (typeof idx === 'number' && bm.morphTargetInfluences) {
          bm.morphTargetInfluences[idx] = 0;
        }
      }
      for (const fb of motion.blink.eyelidFallbackMeshes) {
        fb.mesh.scale.y = fb.baseScaleY;
      }
      motion.blink.blinkStartAt = null;
      return;
    }

    motion.elapsed += clampedDelta;
    const t = motion.elapsed;

    // 1. 자연스러운 호흡 리듬 & 미세 체중 이동
    const breathWave = Math.sin(t * 1.45);
    const swayWave = Math.sin(t * 0.48);
    rootGroup.position.y = breathWave * 0.0022;
    rootGroup.position.x = swayWave * 0.003;
    rootGroup.scale.set(1 + breathWave * 0.0024, 1 + breathWave * 0.0032, 1 + breathWave * 0.0024);
    rootGroup.rotation.y = Math.sin(t * 0.34) * 0.018;

    // 2. 미세 시선·두부 아이들 모션
    const headPitch = Math.sin(t * 0.62) * 0.014;
    const headYaw = Math.sin(t * 0.41 + 0.7) * 0.022;
    for (const h of motion.headMeshes) {
      h.mesh.rotation.x = h.baseRotX + headPitch;
      h.mesh.rotation.y = h.baseRotY + headYaw;
    }

    // 3. 비주기적 눈 깜빡임 (3.5~6.0초 랜덤 간격)
    let blinkWeight = 0;
    const blink = motion.blink;
    if (blink.blinkStartAt === null && t >= blink.nextBlinkAt) {
      blink.blinkStartAt = t;
    }
    if (blink.blinkStartAt !== null) {
      const progress = (t - blink.blinkStartAt) / blink.blinkDuration;
      if (progress >= 1) {
        blink.blinkStartAt = null;
        blink.nextBlinkAt = t + randomNextBlinkDelay();
        blinkWeight = 0;
      } else {
        // smooth triangle wave: 빠르게 감고 부드럽게 뜨기
        blinkWeight = progress < 0.42
          ? Math.sin((progress / 0.42) * (Math.PI * 0.5))
          : Math.cos(((progress - 0.42) / 0.58) * (Math.PI * 0.5));
      }
    }

    if (blink.blinkMeshes.length > 0) {
      for (const bm of blink.blinkMeshes) {
        const idx = bm.morphTargetDictionary?.morph_blink;
        if (typeof idx === 'number' && bm.morphTargetInfluences) {
          bm.morphTargetInfluences[idx] = blinkWeight;
        }
      }
    } else if (blink.eyelidFallbackMeshes.length > 0) {
      for (const fb of blink.eyelidFallbackMeshes) {
        fb.mesh.scale.y = fb.baseScaleY * (1 + blinkWeight * 0.65);
      }
    }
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
    <group ref={rootGroupRef} name="avatar_rig_root">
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
