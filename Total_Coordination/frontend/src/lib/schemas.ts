import { z } from 'zod';
import {
  MORPH_TARGET_KEYS,
  type AvatarJobResponse,
  type AvatarProfile,
  type BodyMeasurementsCm,
  type CatalogItem,
  type MorphWeights,
  type OutfitState,
  type SavedOutfitRecord,
  type SmplxBetas,
} from '@contracts/catalog_types';

export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

export const REFERENCE_MEASUREMENTS_CM: Readonly<BodyMeasurementsCm> = {
  height: 168.0,
  chest: 88.0,
  waist: 68.0,
  hip: 94.0,
  shoulderWidth: 40.0,
};

export const MEASUREMENT_RANGES: Readonly<
  Record<keyof BodyMeasurementsCm, { min: number; max: number; step: number; label: string }>
> = {
  height: { min: 130.0, max: 220.0, step: 0.5, label: '신장' },
  chest: { min: 60.0, max: 150.0, step: 0.5, label: '가슴 둘레' },
  waist: { min: 45.0, max: 140.0, step: 0.5, label: '허리 둘레' },
  hip: { min: 65.0, max: 160.0, step: 0.5, label: '골반 둘레' },
  shoulderWidth: { min: 30.0, max: 65.0, step: 0.5, label: '어깨 너비' },
};

export const hexColorSchema = z
  .string()
  .regex(HEX_COLOR_REGEX, '유효한 HEX 색상 코드(#RRGGBB)를 입력해 주세요.');

export const unitIntervalSchema = z
  .number()
  .finite('유효한 숫자여야 합니다.')
  .min(0.0, '값은 0.0 이상이어야 합니다.')
  .max(1.0, '값은 1.0 이하여야 합니다.');

export const smplxBetaValueSchema = z
  .number()
  .finite('유효한 숫자여야 합니다.')
  .min(-3.0, 'beta 값은 -3.0 이상이어야 합니다.')
  .max(3.0, 'beta 값은 3.0 이하여야 합니다.');

export const smplxBetasSchema = z.tuple([
  smplxBetaValueSchema,
  smplxBetaValueSchema,
  smplxBetaValueSchema,
  smplxBetaValueSchema,
  smplxBetaValueSchema,
  smplxBetaValueSchema,
  smplxBetaValueSchema,
  smplxBetaValueSchema,
  smplxBetaValueSchema,
  smplxBetaValueSchema,
]);

export const bodyMeasurementsSchema = z
  .object({
    height: z.number().finite().min(130.0).max(220.0),
    chest: z.number().finite().min(60.0).max(150.0),
    waist: z.number().finite().min(45.0).max(140.0),
    hip: z.number().finite().min(65.0).max(160.0),
    shoulderWidth: z.number().finite().min(30.0).max(65.0),
  })
  .strict();

export const morphWeightsSchema = z
  .object({
    morph_chest_scale: unitIntervalSchema,
    morph_waist_scale: unitIntervalSchema,
    morph_hip_scale: unitIntervalSchema,
    morph_shoulder_width: unitIntervalSchema,
    morph_height_scale: unitIntervalSchema,
  })
  .strict();

export const inferenceModeSchema = z.enum(['cuda', 'cpu', 'mock']);

export const inferenceRuntimeResponseSchema = z
  .object({
    configuredMode: z.string().trim().min(1),
    effectiveMode: inferenceModeSchema,
    torchInstalled: z.boolean(),
    cudaAvailable: z.boolean(),
    cudaDeviceName: z.string().nullable().optional(),
    modelDirConfigured: z.boolean(),
    weightsReady: z.boolean(),
    modelFilesFound: z.array(z.string()),
    fallbackReason: z.string().nullable().optional(),
  })
  .strict();

export type InferenceRuntimeInfo = z.infer<typeof inferenceRuntimeResponseSchema>;

export const avatarProfileSchema = z
  .object({
    avatarId: z.string().uuid('올바른 UUID 형식의 avatarId가 필요합니다.'),
    measurementsCm: bodyMeasurementsSchema,
    smplxBetas: smplxBetasSchema,
    morphWeights: morphWeightsSchema,
    skinToneHex: hexColorSchema,
    inferenceMode: inferenceModeSchema.optional(),
    createdAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export const catalogCategorySchema = z.enum(['hair', 'top', 'bottom', 'shoes', 'accessory']);

export const accessorySlotSchema = z.enum(['earring', 'necklace', 'glasses', 'hat', 'bag']);

const optionalUnitIntervalSchema = z.preprocess(
  (value) => (value === null ? undefined : value),
  unitIntervalSchema.optional(),
);

export const partCustomizationSchema = z
  .object({
    itemId: z.string().trim().min(1, '파츠 ID가 비어 있습니다.'),
    colorHex: hexColorSchema,
    roughness: unitIntervalSchema,
    metalness: optionalUnitIntervalSchema,
  })
  .strict();

export const accessoryCustomizationSchema = z
  .object({
    slot: accessorySlotSchema,
    itemId: z.string().trim().min(1, '악세서리 ID가 비어 있습니다.'),
    colorHex: hexColorSchema,
    roughness: optionalUnitIntervalSchema,
    metalness: unitIntervalSchema,
  })
  .strict();

export const makeupLayerSchema = z
  .object({
    colorHex: hexColorSchema,
    opacity: unitIntervalSchema,
  })
  .strict();

export const lipMakeupLayerSchema = z
  .object({
    colorHex: hexColorSchema,
    opacity: unitIntervalSchema,
    gloss: unitIntervalSchema,
  })
  .strict();

export const makeupStateSchema = z
  .object({
    foundation: makeupLayerSchema,
    lip: lipMakeupLayerSchema,
    blush: makeupLayerSchema,
    eyeshadow: makeupLayerSchema,
  })
  .strict();

export const outfitPartsStateSchema = z
  .object({
    hair: partCustomizationSchema.nullable(),
    top: partCustomizationSchema.nullable(),
    bottom: partCustomizationSchema.nullable(),
    shoes: partCustomizationSchema.nullable(),
    accessories: z.array(accessoryCustomizationSchema),
  })
  .strict();

export const outfitStateSchema = z
  .object({
    outfitName: z.string().trim().min(1, '코디 이름을 입력해 주세요.').max(80, '코디 이름은 80자 이하여야 합니다.'),
    parts: outfitPartsStateSchema,
    makeup: makeupStateSchema,
  })
  .strict();

export const catalogItemSchema = z
  .object({
    id: z.string().trim().min(1),
    category: catalogCategorySchema,
    slot: accessorySlotSchema.nullable(),
    name: z.string().trim().min(1),
    glbUrl: z.string().trim().min(1),
    thumbnailUrl: z.string().trim().min(1),
    defaultColorHex: hexColorSchema,
    defaultRoughness: unitIntervalSchema,
    defaultMetalness: unitIntervalSchema,
    supportsMorphs: z.boolean(),
  })
  .strict();

export const photoViewAngleSchema = z.enum(['front', 'side', 'back']);

export const multiViewAnalysisSummarySchema = z
  .object({
    viewsProvided: z.array(photoViewAngleSchema),
    estimatedSkinToneHex: hexColorSchema.nullable().optional(),
    estimatedHairColorHex: hexColorSchema.nullable().optional(),
    silhouetteConfidence: unitIntervalSchema,
    estimatedMeasurementsCm: bodyMeasurementsSchema.nullable().optional(),
  })
  .strict();

export type MultiViewAnalysisSummary = z.infer<typeof multiViewAnalysisSummarySchema>;

export const reconstructionProviderInfoSchema = z
  .object({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    kind: z.string().trim().min(1),
    configured: z.boolean(),
    supportsMultiView: z.boolean(),
    supportsCustomGlb: z.boolean(),
    description: z.string(),
  })
  .strict();

export type ReconstructionProviderInfo = z.infer<typeof reconstructionProviderInfoSchema>;

export const avatarJobStatusSchema = z.enum(['queued', 'processing', 'completed', 'failed']);

export const avatarJobResponseSchema = z
  .object({
    jobId: z.string().trim().min(1),
    status: avatarJobStatusSchema,
    progress: z.number().finite().min(0).max(100),
    inferenceMode: inferenceModeSchema.optional(),
    providerId: z.string().trim().min(1).nullable().optional(),
    customAvatarGlbUrl: z.string().trim().min(1).nullable().optional(),
    multiViewAnalysis: multiViewAnalysisSummarySchema.nullable().optional(),
    result: avatarProfileSchema.nullable().optional(),
    errorMessage: z.string().nullable().optional(),
    createdAt: z.string().datetime({ offset: true }).optional(),
    updatedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export interface ExtendedAvatarJobResponse extends AvatarJobResponse {
  providerId?: string | null;
  customAvatarGlbUrl?: string | null;
  multiViewAnalysis?: MultiViewAnalysisSummary | null;
}

export const savedOutfitRecordSchema = z
  .object({
    id: z.string().trim().min(1),
    userId: z.string().nullable().optional(),
    avatarJobId: z.string().nullable().optional(),
    name: z.string().trim().min(1).max(80),
    stateJson: outfitStateSchema,
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();

// Compile-time drift checks against shared contract interfaces
export type ValidatedAvatarProfile = z.infer<typeof avatarProfileSchema> & AvatarProfile;
export type ValidatedOutfitState = z.infer<typeof outfitStateSchema> & OutfitState;
export type ValidatedCatalogItem = z.infer<typeof catalogItemSchema> & CatalogItem;
export type ValidatedAvatarJobResponse = z.infer<typeof avatarJobResponseSchema> & AvatarJobResponse;
export type ValidatedSavedOutfitRecord = z.infer<typeof savedOutfitRecordSchema> & SavedOutfitRecord;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

export function clamp01(value: number): number {
  return clamp(value, 0.0, 1.0);
}

/**
 * shared/contracts/avatar_schema.json 의 x-canonical-mapping 공식 구현
 */
export function measurementsToBetas(measurements: BodyMeasurementsCm): SmplxBetas {
  const { height, chest, waist, hip, shoulderWidth } = measurements;
  return [
    clamp((height - 168.0) / 15.0, -3.0, 3.0),
    clamp((chest - 88.0) / 12.0, -3.0, 3.0),
    clamp((waist - 68.0) / 12.0, -3.0, 3.0),
    clamp((hip - 94.0) / 12.0, -3.0, 3.0),
    clamp((shoulderWidth - 40.0) / 5.0, -3.0, 3.0),
    clamp((waist / hip - 68.0 / 94.0) * 6.0, -3.0, 3.0),
    clamp((chest - waist - 20.0) / 10.0, -3.0, 3.0),
    0.0,
    0.0,
    0.0,
  ];
}

/**
 * shared/contracts/avatar_schema.json 의 betasToMorphWeights 공식 구현
 */
export function betasToMorphWeights(betas: SmplxBetas): MorphWeights {
  return {
    morph_height_scale: clamp01((betas[0] + 3.0) / 6.0),
    morph_chest_scale: clamp01((betas[1] + 3.0) / 6.0),
    morph_waist_scale: clamp01((betas[2] + 3.0) / 6.0),
    morph_hip_scale: clamp01((betas[3] + 3.0) / 6.0),
    morph_shoulder_width: clamp01((betas[4] + 3.0) / 6.0),
  };
}

export function normalizeHexColor(value: string): string {
  const trimmed = value.trim();
  const prefixed = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
  return prefixed.toUpperCase();
}

export function isValidHexColor(value: string): boolean {
  return HEX_COLOR_REGEX.test(value);
}

export function cloneAvatarProfile(profile: AvatarProfile): AvatarProfile {
  return {
    ...profile,
    measurementsCm: { ...profile.measurementsCm },
    smplxBetas: [...profile.smplxBetas] as unknown as SmplxBetas,
    morphWeights: {
      morph_chest_scale: profile.morphWeights.morph_chest_scale,
      morph_waist_scale: profile.morphWeights.morph_waist_scale,
      morph_hip_scale: profile.morphWeights.morph_hip_scale,
      morph_shoulder_width: profile.morphWeights.morph_shoulder_width,
      morph_height_scale: profile.morphWeights.morph_height_scale,
    },
  };
}

export function cloneOutfitState(outfit: OutfitState): OutfitState {
  return {
    outfitName: outfit.outfitName,
    parts: {
      hair: outfit.parts.hair ? { ...outfit.parts.hair } : null,
      top: outfit.parts.top ? { ...outfit.parts.top } : null,
      bottom: outfit.parts.bottom ? { ...outfit.parts.bottom } : null,
      shoes: outfit.parts.shoes ? { ...outfit.parts.shoes } : null,
      accessories: outfit.parts.accessories.map((item) => ({ ...item })),
    },
    makeup: {
      foundation: { ...outfit.makeup.foundation },
      lip: { ...outfit.makeup.lip },
      blush: { ...outfit.makeup.blush },
      eyeshadow: { ...outfit.makeup.eyeshadow },
    },
  };
}

export function formatZodError(error: z.ZodError): string {
  const first = error.issues[0];
  if (!first) {
    return '입력 데이터 형식이 올바르지 않습니다.';
  }
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${path}${first.message}`;
}

export { MORPH_TARGET_KEYS };
