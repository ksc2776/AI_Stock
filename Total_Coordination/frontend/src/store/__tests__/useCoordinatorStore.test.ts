import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AVATAR_PROFILE,
  DEFAULT_CATALOG_ITEMS,
  DEFAULT_OUTFIT_STATE,
  type SmplxBetas,
} from '@contracts/catalog_types';
import {
  LOCAL_STORAGE_OUTFITS_KEY,
  getAvatarJob,
  reconstructAvatar,
  resetLocalMockJobs,
} from '../../lib/api';
import {
  avatarProfileSchema,
  betasToMorphWeights,
  bodyMeasurementsSchema,
  cloneAvatarProfile,
  cloneOutfitState,
  hexColorSchema,
  measurementsToBetas,
  morphWeightsSchema,
  outfitStateSchema,
  savedOutfitRecordSchema,
  smplxBetasSchema,
} from '../../lib/schemas';
import { useCoordinatorStore } from '../useCoordinatorStore';

function resetStore() {
  useCoordinatorStore.setState({
    avatar: cloneAvatarProfile(DEFAULT_AVATAR_PROFILE),
    outfit: cloneOutfitState(DEFAULT_OUTFIT_STATE),
    catalog: DEFAULT_CATALOG_ITEMS.map((item) => ({ ...item })),
    cameraPreset: 'full',
    activeSidebarTab: 'wardrobe',
    activeWardrobeTab: 'clothing',
    savedOutfits: [],
    activeJob: null,
    isGuest: true,
    userEmail: null,
    accessToken: null,
    isSceneLoading: false,
    sceneError: null,
    apiMode: 'local',
    lastValidationError: null,
  });
}

describe('canonical measurement -> betas -> morphWeights mapping & Zod validation', () => {
  it('maps reference measurements to zero betas and 0.5 morph weights', () => {
    const betas = measurementsToBetas({
      height: 168,
      chest: 88,
      waist: 68,
      hip: 94,
      shoulderWidth: 40,
    });
    expect(betas).toHaveLength(10);
    betas.forEach((b) => expect(b).toBeCloseTo(0, 6));

    const morphs = betasToMorphWeights(betas);
    expect(morphs.morph_height_scale).toBeCloseTo(0.5, 6);
    expect(morphs.morph_chest_scale).toBeCloseTo(0.5, 6);
    expect(morphs.morph_waist_scale).toBeCloseTo(0.5, 6);
    expect(morphs.morph_hip_scale).toBeCloseTo(0.5, 6);
    expect(morphs.morph_shoulder_width).toBeCloseTo(0.5, 6);
  });

  it('computes exact canonical formulas and clamps extreme values', () => {
    const maxBetas = measurementsToBetas({
      height: 220,
      chest: 150,
      waist: 140,
      hip: 160,
      shoulderWidth: 65,
    });
    expect(maxBetas[0]).toBe(3.0);
    expect(maxBetas[1]).toBe(3.0);
    expect(maxBetas[2]).toBe(3.0);
    expect(maxBetas[3]).toBe(3.0);
    expect(maxBetas[4]).toBe(3.0);
    expect(maxBetas[7]).toBe(0.0);
    expect(maxBetas[8]).toBe(0.0);
    expect(maxBetas[9]).toBe(0.0);

    const maxMorphs = betasToMorphWeights(maxBetas);
    expect(maxMorphs.morph_height_scale).toBe(1.0);
    expect(maxMorphs.morph_chest_scale).toBe(1.0);
    expect(maxMorphs.morph_waist_scale).toBe(1.0);
    expect(maxMorphs.morph_hip_scale).toBe(1.0);
    expect(maxMorphs.morph_shoulder_width).toBe(1.0);

    const minBetas = measurementsToBetas({
      height: 130,
      chest: 60,
      waist: 45,
      hip: 65,
      shoulderWidth: 30,
    });
    expect(minBetas[0]).toBeCloseTo((130 - 168) / 15, 6);
    expect(minBetas[1]).toBeCloseTo((60 - 88) / 12, 6);
    expect(minBetas[2]).toBeCloseTo((45 - 68) / 12, 6);
    expect(minBetas[3]).toBeCloseTo((65 - 94) / 12, 6);
    expect(minBetas[4]).toBe(-2.0);
    expect(minBetas[5]).toBeCloseTo((45 / 65 - 68 / 94) * 6.0, 6);
    expect(minBetas[6]).toBeCloseTo((60 - 45 - 20) / 10, 6);

    const clampedMorphs = betasToMorphWeights([
      -5, 5, -3, 3, 0, 0, 0, 0, 0, 0,
    ] as unknown as SmplxBetas);
    expect(clampedMorphs.morph_height_scale).toBe(0.0);
    expect(clampedMorphs.morph_chest_scale).toBe(1.0);
    expect(clampedMorphs.morph_waist_scale).toBe(0.0);
    expect(clampedMorphs.morph_hip_scale).toBe(1.0);
    expect(clampedMorphs.morph_shoulder_width).toBe(0.5);
  });

  it('rejects invalid schema payloads strictly with Zod', () => {
    expect(bodyMeasurementsSchema.safeParse({ ...DEFAULT_AVATAR_PROFILE.measurementsCm, height: 129 }).success).toBe(false);
    expect(bodyMeasurementsSchema.safeParse({ ...DEFAULT_AVATAR_PROFILE.measurementsCm, chest: 151 }).success).toBe(false);
    expect(bodyMeasurementsSchema.safeParse({ ...DEFAULT_AVATAR_PROFILE.measurementsCm, extra: 1 }).success).toBe(false);

    expect(hexColorSchema.safeParse('#FFF').success).toBe(false);
    expect(hexColorSchema.safeParse('E8C3A9').success).toBe(false);
    expect(hexColorSchema.safeParse('#GGGGGG').success).toBe(false);
    expect(hexColorSchema.safeParse('#E8C3A9').success).toBe(true);

    expect(smplxBetasSchema.safeParse([0, 0, 0, 0, 0, 0, 0, 0, 0]).success).toBe(false);
    expect(smplxBetasSchema.safeParse([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).success).toBe(false);
    expect(smplxBetasSchema.safeParse([3.1, 0, 0, 0, 0, 0, 0, 0, 0, 0]).success).toBe(false);
    expect(smplxBetasSchema.safeParse([-3.0, 3.0, 0, 0, 0, 0, 0, 0, 0, 0]).success).toBe(true);

    expect(
      morphWeightsSchema.safeParse({
        ...DEFAULT_AVATAR_PROFILE.morphWeights,
        morph_chest_scale: 1.2,
      }).success,
    ).toBe(false);

    expect(
      outfitStateSchema.safeParse({
        ...DEFAULT_OUTFIT_STATE,
        outfitName: '   ',
      }).success,
    ).toBe(false);
  });

  it('normalizes null optional PBR fields in savedOutfitRecordSchema while rejecting invalid numbers', () => {
    const baseRecord = {
      id: 'c3418055-f862-42a7-81b6-b093ec901a3a',
      userId: null,
      avatarJobId: null,
      name: '검증 테스트 룩',
      createdAt: '2026-12-28T10:42:00+00:00',
      updatedAt: '2026-12-28T10:42:00+00:00',
      stateJson: {
        ...DEFAULT_OUTFIT_STATE,
        outfitName: '검증 테스트 룩',
        parts: {
          ...DEFAULT_OUTFIT_STATE.parts,
          bottom: {
            itemId: 'bottom_slacks_01',
            colorHex: '#374151',
            roughness: 0.8,
            metalness: null,
          },
          shoes: {
            itemId: 'shoes_loafer_01',
            colorHex: '#111827',
            roughness: 0.35,
            metalness: null,
          },
          accessories: [
            {
              slot: 'earring' as const,
              itemId: 'acc_stud_01',
              colorHex: '#D4AF37',
              roughness: null,
              metalness: 0.9,
            },
          ],
        },
      },
    };

    const parsedNull = savedOutfitRecordSchema.parse(baseRecord);
    expect(parsedNull.stateJson.parts.bottom?.metalness).toBeUndefined();
    expect(parsedNull.stateJson.parts.shoes?.metalness).toBeUndefined();
    expect(parsedNull.stateJson.parts.accessories[0]?.roughness).toBeUndefined();

    const omittedRecord = {
      ...baseRecord,
      stateJson: {
        ...DEFAULT_OUTFIT_STATE,
        outfitName: '검증 테스트 룩',
        parts: {
          ...DEFAULT_OUTFIT_STATE.parts,
          bottom: {
            itemId: 'bottom_slacks_01',
            colorHex: '#374151',
            roughness: 0.8,
          },
          accessories: [
            {
              slot: 'earring' as const,
              itemId: 'acc_stud_01',
              colorHex: '#D4AF37',
              metalness: 0.9,
            },
          ],
        },
      },
    };
    expect(savedOutfitRecordSchema.safeParse(omittedRecord).success).toBe(true);

    const invalidNumberRecord = {
      ...baseRecord,
      stateJson: {
        ...baseRecord.stateJson,
        parts: {
          ...baseRecord.stateJson.parts,
          bottom: {
            itemId: 'bottom_slacks_01',
            colorHex: '#374151',
            roughness: 0.8,
            metalness: 1.5,
          },
        },
      },
    };
    expect(savedOutfitRecordSchema.safeParse(invalidNumberRecord).success).toBe(false);
  });
});

describe('useCoordinatorStore actions & local fallback flows', () => {
  beforeEach(() => {
    resetStore();
    resetLocalMockJobs();
    window.localStorage.clear();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('updates measurements and rejects out-of-range measurements without mutating state', () => {
    const ok = useCoordinatorStore.getState().setMeasurements({ height: 183, chest: 100 });
    expect(ok).toBe(true);
    const updated = useCoordinatorStore.getState().avatar;
    expect(updated.measurementsCm.height).toBe(183);
    expect(updated.smplxBetas[0]).toBeCloseTo(1.0, 6);
    expect(updated.smplxBetas[1]).toBeCloseTo(1.0, 6);
    expect(updated.morphWeights.morph_height_scale).toBeCloseTo(4 / 6, 6);

    const rejected = useCoordinatorStore.getState().setMeasurements({ height: 250 });
    expect(rejected).toBe(false);
    expect(useCoordinatorStore.getState().avatar.measurementsCm.height).toBe(183);
    expect(useCoordinatorStore.getState().lastValidationError).not.toBeNull();
  });

  it('blocks invalid smplxBetas length and invalid skinTone/material patches', () => {
    expect(useCoordinatorStore.getState().setSmplxBetas([0, 0, 0])).toBe(false);
    expect(useCoordinatorStore.getState().setSmplxBetas([0, 0, 0, 0, 0, 0, 0, 0, 0, 5])).toBe(false);
    expect(useCoordinatorStore.getState().setSkinTone('not-a-color')).toBe(false);
    expect(useCoordinatorStore.getState().updatePartMaterial('top', { roughness: 1.5 })).toBe(false);
    expect(useCoordinatorStore.getState().updateLipMakeup({ gloss: -0.2 })).toBe(false);
  });

  it('supports equipping, material customization, and multi-slot accessory toggles', () => {
    const store = useCoordinatorStore.getState();

    expect(store.equipPart('top', 'top_knit_01')).toBe(true);
    expect(useCoordinatorStore.getState().outfit.parts.top?.itemId).toBe('top_knit_01');
    expect(store.updatePartMaterial('top', { colorHex: '#AABBCC', roughness: 0.3, metalness: 0.2 })).toBe(true);
    expect(useCoordinatorStore.getState().outfit.parts.top).toMatchObject({
      itemId: 'top_knit_01',
      colorHex: '#AABBCC',
      roughness: 0.3,
      metalness: 0.2,
    });

    // Initially only earring is equipped
    expect(useCoordinatorStore.getState().outfit.parts.accessories).toHaveLength(1);

    // Add necklace and glasses alongside earring (multi-slot)
    expect(store.toggleAccessory('acc_necklace_01')).toBe(true);
    expect(store.toggleAccessory('acc_glasses_01')).toBe(true);
    expect(useCoordinatorStore.getState().outfit.parts.accessories.map((a) => a.slot)).toEqual([
      'earring',
      'necklace',
      'glasses',
    ]);

    // Toggle off necklace without affecting earring/glasses
    expect(store.toggleAccessory('acc_necklace_01')).toBe(true);
    expect(useCoordinatorStore.getState().outfit.parts.accessories.map((a) => a.slot)).toEqual([
      'earring',
      'glasses',
    ]);

    // Update glasses metalness & color
    expect(store.updateAccessoryMaterial('glasses', { colorHex: '#123456', metalness: 0.95 })).toBe(true);
    const glasses = useCoordinatorStore
      .getState()
      .outfit.parts.accessories.find((a) => a.slot === 'glasses');
    expect(glasses?.colorHex).toBe('#123456');
    expect(glasses?.metalness).toBe(0.95);
  });

  it('saves, resets, loads, and removes outfits via localStorage fallback', async () => {
    const store = useCoordinatorStore.getState();
    store.equipPart('hair', 'hair_long_01');
    store.updateLipMakeup({ colorHex: '#A83F4B', opacity: 0.9, gloss: 0.7 });

    const saved = await store.saveCurrentOutfit('이브닝 룩');
    expect(saved).not.toBeNull();
    expect(useCoordinatorStore.getState().apiMode).toBe('local');
    expect(useCoordinatorStore.getState().savedOutfits).toHaveLength(1);
    expect(window.localStorage.getItem(LOCAL_STORAGE_OUTFITS_KEY)).not.toBeNull();

    store.resetOutfit();
    expect(useCoordinatorStore.getState().outfit.parts.hair?.itemId).toBe('hair_bob_01');
    expect(useCoordinatorStore.getState().outfit.makeup.lip.colorHex).toBe('#C85A66');

    expect(store.loadOutfit(saved!.id)).toBe(true);
    expect(useCoordinatorStore.getState().outfit.outfitName).toBe('이브닝 룩');
    expect(useCoordinatorStore.getState().outfit.parts.hair?.itemId).toBe('hair_long_01');
    expect(useCoordinatorStore.getState().outfit.makeup.lip.gloss).toBe(0.7);

    const removed = await store.removeOutfit(saved!.id);
    expect(removed).toBe(true);
    expect(useCoordinatorStore.getState().savedOutfits).toHaveLength(0);
  });

  it('simulates local avatar reconstruction job lifecycle with Zod-validated profile', async () => {
    const created = await reconstructAvatar({
      measurementsCm: { height: 175, chest: 92, waist: 72, hip: 96, shoulderWidth: 42 },
      skinToneHex: '#D8AC8B',
    });
    expect(created.apiMode).toBe('local');
    expect(created.data.status).toBe('queued');

    const processing = await getAvatarJob(created.data.jobId);
    expect(processing.data.status).toBe('processing');
    expect(processing.data.progress).toBeGreaterThan(created.data.progress);

    const completed = await getAvatarJob(created.data.jobId);
    expect(completed.data.status).toBe('completed');
    expect(completed.data.progress).toBe(100);
    expect(completed.data.result).toBeTruthy();

    const parsedProfile = avatarProfileSchema.safeParse(completed.data.result);
    expect(parsedProfile.success).toBe(true);
  });

  it('throws clear Korean errors when polling a live avatar job fails with network error or 503', async () => {
    const liveJobId = '11111111-1111-4111-8111-111111111111';

    // Network error (stubbed in beforeEach)
    await expect(getAvatarJob(liveJobId)).rejects.toThrow(
      '아바타 복원 상태 조회 실패: 백엔드 서버에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.',
    );

    // Transient gateway 503
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({ detail: 'Service Unavailable' }),
      }),
    );
    await expect(getAvatarJob(liveJobId)).rejects.toThrow(
      '아바타 복원 상태 조회에 실패했습니다. (HTTP 503)',
    );
  });
});
