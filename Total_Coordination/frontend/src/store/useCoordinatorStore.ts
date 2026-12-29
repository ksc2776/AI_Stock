import { create } from 'zustand';
import {
  DEFAULT_AVATAR_PROFILE,
  DEFAULT_CATALOG_ITEMS,
  DEFAULT_OUTFIT_STATE,
  type AccessorySlot,
  type AvatarProfile,
  type BodyMeasurementsCm,
  type CameraPreset,
  type CatalogCategory,
  type CatalogItem,
  type LipMakeupLayer,
  type MakeupLayer,
  type MorphWeights,
  type OutfitState,
  type SavedOutfitRecord,
  type SmplxBetas,
  type UiCategoryTab,
} from '@contracts/catalog_types';
import {
  DEFAULT_PHOTO_ADJUSTMENTS,
  type MultiViewPhotoInput,
  type PhotoProjectionAdjustments,
  type PhotoViewAngle,
} from '../engine/PhotoTextureMapper';
import {
  deleteOutfit as apiDeleteOutfit,
  fetchCatalog as apiFetchCatalog,
  isSafeCustomGlbUrl,
  listOutfits as apiListOutfits,
  saveOutfit as apiSaveOutfit,
  type ApiMode,
} from '../lib/api';
import {
  avatarProfileSchema,
  betasToMorphWeights,
  bodyMeasurementsSchema,
  clamp,
  cloneAvatarProfile,
  cloneOutfitState,
  formatZodError,
  hexColorSchema,
  lipMakeupLayerSchema,
  makeupLayerSchema,
  measurementsToBetas,
  morphWeightsSchema,
  outfitStateSchema,
  smplxBetasSchema,
  unitIntervalSchema,
  type ExtendedAvatarJobResponse,
} from '../lib/schemas';

export type SidebarTab = 'wardrobe' | 'avatar' | 'outfits';
export type EquipablePartCategory = 'hair' | 'top' | 'bottom' | 'shoes';

export interface MaterialPatch {
  colorHex?: string;
  roughness?: number;
  metalness?: number;
}

export interface AuthSessionInput {
  userEmail: string | null;
  accessToken?: string | null;
  isGuest: boolean;
}

export interface CoordinatorState {
  avatar: AvatarProfile;
  outfit: OutfitState;
  catalog: CatalogItem[];
  cameraPreset: CameraPreset;
  activeSidebarTab: SidebarTab;
  activeWardrobeTab: UiCategoryTab;
  savedOutfits: SavedOutfitRecord[];
  activeJob: ExtendedAvatarJobResponse | null;
  lastCompletedAvatarJobId: string | null;
  photoTextures: MultiViewPhotoInput;
  livingMotionEnabled: boolean;
  customAvatarGlbUrl: string | null;
  isGuest: boolean;
  userEmail: string | null;
  accessToken: string | null;
  isSceneLoading: boolean;
  sceneError: string | null;
  apiMode: ApiMode;
  lastValidationError: string | null;

  // Avatar actions
  setMeasurements: (partial: Partial<BodyMeasurementsCm>) => boolean;
  setSmplxBetas: (betas: readonly number[]) => boolean;
  setMorphWeights: (partial: Partial<MorphWeights>) => boolean;
  setSkinTone: (hex: string) => boolean;
  applyAvatarProfile: (profile: AvatarProfile) => boolean;

  // Outfit / Wardrobe actions
  equipPart: (category: EquipablePartCategory, itemId: string) => boolean;
  unequipPart: (category: EquipablePartCategory) => void;
  updatePartMaterial: (category: EquipablePartCategory, patch: MaterialPatch) => boolean;
  toggleAccessory: (itemId: string) => boolean;
  updateAccessoryMaterial: (slot: AccessorySlot, patch: MaterialPatch) => boolean;
  updateMakeupLayer: (
    layer: 'foundation' | 'blush' | 'eyeshadow',
    patch: Partial<MakeupLayer>,
  ) => boolean;
  updateLipMakeup: (patch: Partial<LipMakeupLayer>) => boolean;
  setOutfitName: (name: string) => void;
  resetOutfit: () => void;
  applyOutfitState: (state: OutfitState) => boolean;

  // Photo mapping & realism actions
  setPhotoTextureUrl: (view: PhotoViewAngle, url: string | null) => void;
  updatePhotoAdjustments: (patch: Partial<PhotoProjectionAdjustments>) => void;
  clearPhotoTextures: () => void;
  setLivingMotionEnabled: (enabled: boolean) => void;
  setCustomAvatarGlbUrl: (url: string | null) => void;

  // UI / Viewport actions
  setCameraPreset: (preset: CameraPreset) => void;
  setActiveSidebarTab: (tab: SidebarTab) => void;
  setActiveWardrobeTab: (tab: UiCategoryTab) => void;
  setSceneLoading: (isLoading: boolean) => void;
  setSceneError: (message: string | null) => void;
  setApiMode: (mode: ApiMode) => void;
  setActiveJob: (job: ExtendedAvatarJobResponse | null) => void;
  setAuthSession: (session: AuthSessionInput) => void;
  clearValidationError: () => void;

  // Async sync actions
  syncCatalog: (category?: CatalogCategory) => Promise<void>;
  syncOutfits: () => Promise<void>;
  saveCurrentOutfit: (name?: string) => Promise<SavedOutfitRecord | null>;
  loadOutfit: (outfitId: string) => boolean;
  removeOutfit: (outfitId: string) => Promise<boolean>;
}

function validateMaterialPatch(patch: MaterialPatch): { ok: true } | { ok: false; error: string } {
  if (patch.colorHex !== undefined) {
    const colorCheck = hexColorSchema.safeParse(patch.colorHex);
    if (!colorCheck.success) {
      return { ok: false, error: formatZodError(colorCheck.error) };
    }
  }
  if (patch.roughness !== undefined) {
    const roughCheck = unitIntervalSchema.safeParse(patch.roughness);
    if (!roughCheck.success) {
      return { ok: false, error: formatZodError(roughCheck.error) };
    }
  }
  if (patch.metalness !== undefined) {
    const metalCheck = unitIntervalSchema.safeParse(patch.metalness);
    if (!metalCheck.success) {
      return { ok: false, error: formatZodError(metalCheck.error) };
    }
  }
  return { ok: true };
}

function createDefaultPhotoTextures(): MultiViewPhotoInput {
  return {
    frontUrl: null,
    sideUrl: null,
    backUrl: null,
    adjustments: { ...DEFAULT_PHOTO_ADJUSTMENTS },
  };
}

function revokeBlobUrl(url: string | null): void {
  if (
    url &&
    url.startsWith('blob:') &&
    typeof URL !== 'undefined' &&
    typeof URL.revokeObjectURL === 'function'
  ) {
    URL.revokeObjectURL(url);
  }
}

export const useCoordinatorStore = create<CoordinatorState>((set, get) => ({
  avatar: cloneAvatarProfile(DEFAULT_AVATAR_PROFILE),
  outfit: cloneOutfitState(DEFAULT_OUTFIT_STATE),
  catalog: DEFAULT_CATALOG_ITEMS.map((item) => ({ ...item })),
  cameraPreset: 'full',
  activeSidebarTab: 'wardrobe',
  activeWardrobeTab: 'clothing',
  savedOutfits: [],
  activeJob: null,
  lastCompletedAvatarJobId: null,
  photoTextures: createDefaultPhotoTextures(),
  livingMotionEnabled: true,
  customAvatarGlbUrl: null,
  isGuest: true,
  userEmail: null,
  accessToken: null,
  isSceneLoading: false,
  sceneError: null,
  apiMode: 'local',
  lastValidationError: null,

  setMeasurements: (partial) => {
    const currentAvatar = get().avatar;
    const merged: BodyMeasurementsCm = {
      ...currentAvatar.measurementsCm,
      ...partial,
    };
    const parsedMeasurements = bodyMeasurementsSchema.safeParse(merged);
    if (!parsedMeasurements.success) {
      set({ lastValidationError: formatZodError(parsedMeasurements.error) });
      return false;
    }

    const smplxBetas = measurementsToBetas(parsedMeasurements.data);
    const morphWeights = betasToMorphWeights(smplxBetas);
    const nextAvatar: AvatarProfile = {
      ...currentAvatar,
      measurementsCm: parsedMeasurements.data,
      smplxBetas,
      morphWeights,
    };

    const parsedProfile = avatarProfileSchema.safeParse(nextAvatar);
    if (!parsedProfile.success) {
      set({ lastValidationError: formatZodError(parsedProfile.error) });
      return false;
    }

    set({ avatar: parsedProfile.data, lastValidationError: null });
    return true;
  },

  setSmplxBetas: (betas) => {
    const parsed = smplxBetasSchema.safeParse(betas);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return false;
    }
    const validBetas: SmplxBetas = parsed.data;
    const nextMorphs = betasToMorphWeights(validBetas);
    set((state) => ({
      avatar: {
        ...state.avatar,
        smplxBetas: validBetas,
        morphWeights: nextMorphs,
      },
      lastValidationError: null,
    }));
    return true;
  },

  setMorphWeights: (partial) => {
    const merged: MorphWeights = {
      ...get().avatar.morphWeights,
      ...partial,
    };
    const parsed = morphWeightsSchema.safeParse(merged);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return false;
    }
    set((state) => ({
      avatar: {
        ...state.avatar,
        morphWeights: parsed.data,
      },
      lastValidationError: null,
    }));
    return true;
  },

  setSkinTone: (hex) => {
    const parsed = hexColorSchema.safeParse(hex);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return false;
    }
    set((state) => ({
      avatar: {
        ...state.avatar,
        skinToneHex: parsed.data,
      },
      lastValidationError: null,
    }));
    return true;
  },

  applyAvatarProfile: (profile) => {
    const parsed = avatarProfileSchema.safeParse(profile);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return false;
    }
    set({ avatar: cloneAvatarProfile(parsed.data), lastValidationError: null });
    return true;
  },

  equipPart: (category, itemId) => {
    const item = get().catalog.find((entry) => entry.id === itemId && entry.category === category);
    if (!item) {
      set({ lastValidationError: `카탈로그에서 파츠(${itemId})를 찾을 수 없습니다.` });
      return false;
    }
    set((state) => ({
      outfit: {
        ...state.outfit,
        parts: {
          ...state.outfit.parts,
          [category]: {
            itemId: item.id,
            colorHex: item.defaultColorHex,
            roughness: item.defaultRoughness,
            metalness: item.defaultMetalness,
          },
        },
      },
      lastValidationError: null,
    }));
    return true;
  },

  unequipPart: (category) => {
    set((state) => ({
      outfit: {
        ...state.outfit,
        parts: {
          ...state.outfit.parts,
          [category]: null,
        },
      },
      lastValidationError: null,
    }));
  },

  updatePartMaterial: (category, patch) => {
    const currentPart = get().outfit.parts[category];
    if (!currentPart) {
      return false;
    }
    const validation = validateMaterialPatch(patch);
    if (!validation.ok) {
      set({ lastValidationError: validation.error });
      return false;
    }
    set((state) => {
      const target = state.outfit.parts[category];
      if (!target) {
        return state;
      }
      return {
        outfit: {
          ...state.outfit,
          parts: {
            ...state.outfit.parts,
            [category]: {
              ...target,
              ...(patch.colorHex !== undefined ? { colorHex: patch.colorHex } : {}),
              ...(patch.roughness !== undefined ? { roughness: patch.roughness } : {}),
              ...(patch.metalness !== undefined ? { metalness: patch.metalness } : {}),
            },
          },
        },
        lastValidationError: null,
      };
    });
    return true;
  },

  toggleAccessory: (itemId) => {
    const item = get().catalog.find(
      (entry) => entry.id === itemId && entry.category === 'accessory' && entry.slot !== null,
    );
    if (!item || item.slot === null) {
      set({ lastValidationError: `카탈로그에서 악세서리(${itemId})를 찾을 수 없습니다.` });
      return false;
    }
    const targetSlot = item.slot;
    set((state) => {
      const existing = state.outfit.parts.accessories;
      const alreadyEquipped = existing.some((acc) => acc.itemId === item.id);
      const nextAccessories = alreadyEquipped
        ? existing.filter((acc) => acc.itemId !== item.id)
        : [
            ...existing.filter((acc) => acc.slot !== targetSlot),
            {
              slot: targetSlot,
              itemId: item.id,
              colorHex: item.defaultColorHex,
              roughness: item.defaultRoughness,
              metalness: item.defaultMetalness,
            },
          ];
      return {
        outfit: {
          ...state.outfit,
          parts: {
            ...state.outfit.parts,
            accessories: nextAccessories,
          },
        },
        lastValidationError: null,
      };
    });
    return true;
  },

  updateAccessoryMaterial: (slot, patch) => {
    const current = get().outfit.parts.accessories.find((acc) => acc.slot === slot);
    if (!current) {
      return false;
    }
    const validation = validateMaterialPatch(patch);
    if (!validation.ok) {
      set({ lastValidationError: validation.error });
      return false;
    }
    set((state) => ({
      outfit: {
        ...state.outfit,
        parts: {
          ...state.outfit.parts,
          accessories: state.outfit.parts.accessories.map((acc) => {
            if (acc.slot !== slot) {
              return acc;
            }
            return {
              ...acc,
              ...(patch.colorHex !== undefined ? { colorHex: patch.colorHex } : {}),
              ...(patch.roughness !== undefined ? { roughness: patch.roughness } : {}),
              ...(patch.metalness !== undefined ? { metalness: patch.metalness } : {}),
            };
          }),
        },
      },
      lastValidationError: null,
    }));
    return true;
  },

  updateMakeupLayer: (layer, patch) => {
    const merged: MakeupLayer = {
      ...get().outfit.makeup[layer],
      ...patch,
    };
    const parsed = makeupLayerSchema.safeParse(merged);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return false;
    }
    set((state) => ({
      outfit: {
        ...state.outfit,
        makeup: {
          ...state.outfit.makeup,
          [layer]: parsed.data,
        },
      },
      lastValidationError: null,
    }));
    return true;
  },

  updateLipMakeup: (patch) => {
    const merged: LipMakeupLayer = {
      ...get().outfit.makeup.lip,
      ...patch,
    };
    const parsed = lipMakeupLayerSchema.safeParse(merged);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return false;
    }
    set((state) => ({
      outfit: {
        ...state.outfit,
        makeup: {
          ...state.outfit.makeup,
          lip: parsed.data,
        },
      },
      lastValidationError: null,
    }));
    return true;
  },

  setOutfitName: (name) => {
    set((state) => ({
      outfit: {
        ...state.outfit,
        outfitName: name,
      },
    }));
  },

  resetOutfit: () => {
    set({
      outfit: cloneOutfitState(DEFAULT_OUTFIT_STATE),
      lastValidationError: null,
    });
  },

  applyOutfitState: (nextState) => {
    const parsed = outfitStateSchema.safeParse(nextState);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return false;
    }
    set({
      outfit: cloneOutfitState(parsed.data),
      lastValidationError: null,
    });
    return true;
  },

  setPhotoTextureUrl: (view, url) => {
    const key: 'frontUrl' | 'sideUrl' | 'backUrl' =
      view === 'front' ? 'frontUrl' : view === 'side' ? 'sideUrl' : 'backUrl';
    const prevUrl = get().photoTextures[key];
    if (prevUrl && prevUrl !== url) {
      revokeBlobUrl(prevUrl);
    }
    set((state) => ({
      photoTextures: {
        ...state.photoTextures,
        [key]: url,
      },
    }));
  },

  updatePhotoAdjustments: (patch) => {
    set((state) => {
      const current = state.photoTextures.adjustments;
      return {
        photoTextures: {
          ...state.photoTextures,
          adjustments: {
            offsetX:
              patch.offsetX !== undefined
                ? clamp(patch.offsetX, -0.5, 0.5)
                : current.offsetX,
            offsetY:
              patch.offsetY !== undefined
                ? clamp(patch.offsetY, -0.5, 0.5)
                : current.offsetY,
            scale:
              patch.scale !== undefined
                ? clamp(patch.scale, 0.5, 2.0)
                : current.scale,
            blendStrength:
              patch.blendStrength !== undefined
                ? clamp(patch.blendStrength, 0.0, 1.0)
                : current.blendStrength,
            matchSkinTone:
              patch.matchSkinTone !== undefined
                ? patch.matchSkinTone
                : current.matchSkinTone,
            autoFit:
              patch.autoFit !== undefined
                ? patch.autoFit
                : (current.autoFit ?? true),
          },
        },
      };
    });
  },

  clearPhotoTextures: () => {
    const current = get().photoTextures;
    revokeBlobUrl(current.frontUrl);
    revokeBlobUrl(current.sideUrl);
    revokeBlobUrl(current.backUrl);
    set({ photoTextures: createDefaultPhotoTextures() });
  },

  setLivingMotionEnabled: (enabled) => set({ livingMotionEnabled: enabled }),

  setCustomAvatarGlbUrl: (url) => {
    if (url === null) {
      set({ customAvatarGlbUrl: null });
      return;
    }
    set({ customAvatarGlbUrl: isSafeCustomGlbUrl(url) ? url.trim() : null });
  },

  setCameraPreset: (preset) => set({ cameraPreset: preset }),
  setActiveSidebarTab: (tab) => set({ activeSidebarTab: tab }),
  setActiveWardrobeTab: (tab) => set({ activeWardrobeTab: tab }),
  setSceneLoading: (isLoading) => set({ isSceneLoading: isLoading }),
  setSceneError: (message) => set({ sceneError: message }),
  setApiMode: (mode) => set({ apiMode: mode }),
  setActiveJob: (job) =>
    set((state) => ({
      activeJob: job,
      lastCompletedAvatarJobId:
        job?.status === 'completed' ? job.jobId : state.lastCompletedAvatarJobId,
    })),
  setAuthSession: (session) =>
    set({
      userEmail: session.userEmail,
      accessToken: session.accessToken ?? null,
      isGuest: session.isGuest,
    }),
  clearValidationError: () => set({ lastValidationError: null }),

  syncCatalog: async (category) => {
    try {
      const result = await apiFetchCatalog(category, get().accessToken);
      set({ catalog: result.data, apiMode: result.apiMode });
    } catch (error) {
      const message = error instanceof Error ? error.message : '카탈로그 동기화에 실패했습니다.';
      set({ lastValidationError: message });
    }
  },

  syncOutfits: async () => {
    try {
      const result = await apiListOutfits(get().accessToken);
      set({ savedOutfits: result.data, apiMode: result.apiMode });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : '저장된 코디 목록 동기화에 실패했습니다.';
      set({ lastValidationError: message });
    }
  },

  saveCurrentOutfit: async (name) => {
    const { outfit, activeJob, lastCompletedAvatarJobId, accessToken } = get();
    const resolvedName = (name ?? outfit.outfitName).trim() || DEFAULT_OUTFIT_STATE.outfitName;
    const candidateState: OutfitState = {
      ...cloneOutfitState(outfit),
      outfitName: resolvedName,
    };

    const parsed = outfitStateSchema.safeParse(candidateState);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return null;
    }

    try {
      const result = await apiSaveOutfit(
        {
          name: resolvedName,
          stateJson: parsed.data,
          avatarJobId: activeJob?.jobId ?? lastCompletedAvatarJobId ?? null,
        },
        accessToken,
      );
      set((state) => ({
        outfit: { ...state.outfit, outfitName: resolvedName },
        savedOutfits: [result.data, ...state.savedOutfits.filter((o) => o.id !== result.data.id)],
        apiMode: result.apiMode,
        lastValidationError: null,
      }));
      return result.data;
    } catch (error) {
      const message = error instanceof Error ? error.message : '코디 저장에 실패했습니다.';
      set({ lastValidationError: message });
      return null;
    }
  },

  loadOutfit: (outfitId) => {
    const target = get().savedOutfits.find((record) => record.id === outfitId);
    if (!target) {
      set({ lastValidationError: '선택한 코디를 찾을 수 없습니다.' });
      return false;
    }
    const parsed = outfitStateSchema.safeParse(target.stateJson);
    if (!parsed.success) {
      set({ lastValidationError: formatZodError(parsed.error) });
      return false;
    }
    set({
      outfit: cloneOutfitState(parsed.data),
      lastValidationError: null,
    });
    return true;
  },

  removeOutfit: async (outfitId) => {
    try {
      const result = await apiDeleteOutfit(outfitId, get().accessToken);
      set((state) => ({
        savedOutfits: state.savedOutfits.filter((item) => item.id !== result.data.id),
        apiMode: result.apiMode,
        lastValidationError: null,
      }));
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : '코디 삭제에 실패했습니다.';
      set({ lastValidationError: message });
      return false;
    }
  },
}));
