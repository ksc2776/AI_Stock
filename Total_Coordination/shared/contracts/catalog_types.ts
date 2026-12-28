/**
 * 3D 토탈 코디네이션 MVP 공용 타입 및 표준 카탈로그 계약
 * (0단계 코디네이터 선행 생성 — 모든 워커 읽기 전용 기준)
 */

export const MORPH_TARGET_KEYS = [
  'morph_chest_scale',
  'morph_waist_scale',
  'morph_hip_scale',
  'morph_shoulder_width',
  'morph_height_scale',
] as const;

export type MorphTargetKey = (typeof MORPH_TARGET_KEYS)[number];

export type MorphWeights = Record<MorphTargetKey, number>;

export interface BodyMeasurementsCm {
  height: number;
  chest: number;
  waist: number;
  hip: number;
  shoulderWidth: number;
}

export type SmplxBetas = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export type InferenceMode = 'cuda' | 'cpu' | 'mock';

export interface AvatarProfile {
  avatarId: string;
  measurementsCm: BodyMeasurementsCm;
  smplxBetas: SmplxBetas;
  morphWeights: MorphWeights;
  skinToneHex: string;
  inferenceMode?: InferenceMode;
  createdAt?: string;
}

export type CatalogCategory = 'hair' | 'top' | 'bottom' | 'shoes' | 'accessory';

export type UiCategoryTab = 'makeup' | 'hair' | 'clothing' | 'shoes' | 'accessory';

export type AccessorySlot = 'earring' | 'necklace' | 'glasses' | 'hat' | 'bag';

export interface PartCustomization {
  itemId: string;
  colorHex: string;
  roughness: number;
  metalness?: number;
}

export interface AccessoryCustomization {
  slot: AccessorySlot;
  itemId: string;
  colorHex: string;
  roughness?: number;
  metalness: number;
}

export interface MakeupLayer {
  colorHex: string;
  opacity: number;
}

export interface LipMakeupLayer extends MakeupLayer {
  gloss: number;
}

export interface MakeupState {
  foundation: MakeupLayer;
  lip: LipMakeupLayer;
  blush: MakeupLayer;
  eyeshadow: MakeupLayer;
}

export interface OutfitPartsState {
  hair: PartCustomization | null;
  top: PartCustomization | null;
  bottom: PartCustomization | null;
  shoes: PartCustomization | null;
  accessories: AccessoryCustomization[];
}

export interface OutfitState {
  outfitName: string;
  parts: OutfitPartsState;
  makeup: MakeupState;
}

export interface CatalogItem {
  id: string;
  category: CatalogCategory;
  slot: AccessorySlot | null;
  name: string;
  glbUrl: string;
  thumbnailUrl: string;
  defaultColorHex: string;
  defaultRoughness: number;
  defaultMetalness: number;
  supportsMorphs: boolean;
}

export type CameraPreset = 'full' | 'upper' | 'face';

export interface SceneCanvasProps {
  avatar: AvatarProfile;
  outfit: OutfitState;
  catalog: CatalogItem[];
  cameraPreset: CameraPreset;
  baseAvatarUrl?: string;
  onLoadingChange?: (isLoading: boolean) => void;
  onError?: (message: string | null) => void;
}

export type AvatarJobStatus = 'queued' | 'processing' | 'completed' | 'failed';

export interface AvatarJobResponse {
  jobId: string;
  status: AvatarJobStatus;
  progress: number;
  inferenceMode?: InferenceMode;
  result?: AvatarProfile | null;
  errorMessage?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface SavedOutfitRecord {
  id: string;
  userId?: string | null;
  avatarJobId?: string | null;
  name: string;
  stateJson: OutfitState;
  createdAt: string;
  updatedAt: string;
}

export const BASE_AVATAR_URL = '/assets/avatar_base.glb';

export const DEFAULT_CATALOG_ITEMS: readonly CatalogItem[] = [
  {
    id: 'hair_bob_01',
    category: 'hair',
    slot: null,
    name: '클래식 보브컷',
    glbUrl: '/assets/hair_bob_01.glb',
    thumbnailUrl: '/assets/thumbnails/hair_bob_01.svg',
    defaultColorHex: '#2C1E1A',
    defaultRoughness: 0.45,
    defaultMetalness: 0.05,
    supportsMorphs: false,
  },
  {
    id: 'hair_long_01',
    category: 'hair',
    slot: null,
    name: '롱 웨이브 헤어',
    glbUrl: '/assets/hair_long_01.glb',
    thumbnailUrl: '/assets/thumbnails/hair_long_01.svg',
    defaultColorHex: '#3B2820',
    defaultRoughness: 0.42,
    defaultMetalness: 0.05,
    supportsMorphs: false,
  },
  {
    id: 'top_blazer_01',
    category: 'top',
    slot: null,
    name: '테일러드 블레이저',
    glbUrl: '/assets/top_blazer_01.glb',
    thumbnailUrl: '/assets/thumbnails/top_blazer_01.svg',
    defaultColorHex: '#1F2937',
    defaultRoughness: 0.75,
    defaultMetalness: 0.04,
    supportsMorphs: true,
  },
  {
    id: 'top_knit_01',
    category: 'top',
    slot: null,
    name: '크루넥 니트 탑',
    glbUrl: '/assets/top_knit_01.glb',
    thumbnailUrl: '/assets/thumbnails/top_knit_01.svg',
    defaultColorHex: '#D6C7B2',
    defaultRoughness: 0.88,
    defaultMetalness: 0.0,
    supportsMorphs: true,
  },
  {
    id: 'bottom_slacks_01',
    category: 'bottom',
    slot: null,
    name: '와이드 슬랙스',
    glbUrl: '/assets/bottom_slacks_01.glb',
    thumbnailUrl: '/assets/thumbnails/bottom_slacks_01.svg',
    defaultColorHex: '#374151',
    defaultRoughness: 0.8,
    defaultMetalness: 0.02,
    supportsMorphs: true,
  },
  {
    id: 'bottom_skirt_01',
    category: 'bottom',
    slot: null,
    name: '미디 플리츠 스커트',
    glbUrl: '/assets/bottom_skirt_01.glb',
    thumbnailUrl: '/assets/thumbnails/bottom_skirt_01.svg',
    defaultColorHex: '#5B4E47',
    defaultRoughness: 0.78,
    defaultMetalness: 0.02,
    supportsMorphs: true,
  },
  {
    id: 'shoes_loafer_01',
    category: 'shoes',
    slot: null,
    name: '클래식 페니 로퍼',
    glbUrl: '/assets/shoes_loafer_01.glb',
    thumbnailUrl: '/assets/thumbnails/shoes_loafer_01.svg',
    defaultColorHex: '#111827',
    defaultRoughness: 0.35,
    defaultMetalness: 0.08,
    supportsMorphs: false,
  },
  {
    id: 'shoes_sneaker_01',
    category: 'shoes',
    slot: null,
    name: '미니멀 코트 스니커즈',
    glbUrl: '/assets/shoes_sneaker_01.glb',
    thumbnailUrl: '/assets/thumbnails/shoes_sneaker_01.svg',
    defaultColorHex: '#E5E7EB',
    defaultRoughness: 0.58,
    defaultMetalness: 0.02,
    supportsMorphs: false,
  },
  {
    id: 'acc_stud_01',
    category: 'accessory',
    slot: 'earring',
    name: '골드 스터드 이어링',
    glbUrl: '/assets/acc_stud_01.glb',
    thumbnailUrl: '/assets/thumbnails/acc_stud_01.svg',
    defaultColorHex: '#D4AF37',
    defaultRoughness: 0.22,
    defaultMetalness: 0.9,
    supportsMorphs: false,
  },
  {
    id: 'acc_necklace_01',
    category: 'accessory',
    slot: 'necklace',
    name: '슬림 펜던트 네크리스',
    glbUrl: '/assets/acc_necklace_01.glb',
    thumbnailUrl: '/assets/thumbnails/acc_necklace_01.svg',
    defaultColorHex: '#D4AF37',
    defaultRoughness: 0.2,
    defaultMetalness: 0.92,
    supportsMorphs: false,
  },
  {
    id: 'acc_glasses_01',
    category: 'accessory',
    slot: 'glasses',
    name: '라운드 메탈 아이웨어',
    glbUrl: '/assets/acc_glasses_01.glb',
    thumbnailUrl: '/assets/thumbnails/acc_glasses_01.svg',
    defaultColorHex: '#333333',
    defaultRoughness: 0.25,
    defaultMetalness: 0.85,
    supportsMorphs: false,
  },
] as const;

export const DEFAULT_AVATAR_PROFILE: AvatarProfile = {
  avatarId: '00000000-0000-4000-8000-000000000001',
  measurementsCm: {
    height: 168.0,
    chest: 88.0,
    waist: 68.0,
    hip: 94.0,
    shoulderWidth: 40.0,
  },
  smplxBetas: [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  morphWeights: {
    morph_chest_scale: 0.5,
    morph_waist_scale: 0.5,
    morph_hip_scale: 0.5,
    morph_shoulder_width: 0.5,
    morph_height_scale: 0.5,
  },
  skinToneHex: '#E8C3A9',
  inferenceMode: 'mock',
};

export const DEFAULT_OUTFIT_STATE: OutfitState = {
  outfitName: '데일리 오피스 룩',
  parts: {
    hair: { itemId: 'hair_bob_01', colorHex: '#2C1E1A', roughness: 0.45 },
    top: { itemId: 'top_blazer_01', colorHex: '#1F2937', roughness: 0.75 },
    bottom: { itemId: 'bottom_slacks_01', colorHex: '#374151', roughness: 0.8 },
    shoes: { itemId: 'shoes_loafer_01', colorHex: '#111827', roughness: 0.35 },
    accessories: [
      {
        slot: 'earring',
        itemId: 'acc_stud_01',
        colorHex: '#D4AF37',
        roughness: 0.22,
        metalness: 0.9,
      },
    ],
  },
  makeup: {
    foundation: { colorHex: '#E8C3A9', opacity: 0.35 },
    lip: { colorHex: '#C85A66', opacity: 0.75, gloss: 0.4 },
    blush: { colorHex: '#E08B8B', opacity: 0.4 },
    eyeshadow: { colorHex: '#8C6258', opacity: 0.55 },
  },
};
