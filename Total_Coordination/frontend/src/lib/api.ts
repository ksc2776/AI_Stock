import { z } from 'zod';
import {
  DEFAULT_CATALOG_ITEMS,
  type AvatarProfile,
  type BodyMeasurementsCm,
  type CatalogCategory,
  type CatalogItem,
  type OutfitState,
  type SavedOutfitRecord,
} from '@contracts/catalog_types';
import {
  avatarJobResponseSchema,
  betasToMorphWeights,
  bodyMeasurementsSchema,
  catalogItemSchema,
  cloneOutfitState,
  hexColorSchema,
  inferenceRuntimeResponseSchema,
  measurementsToBetas,
  outfitStateSchema,
  reconstructionProviderInfoSchema,
  savedOutfitRecordSchema,
  type ExtendedAvatarJobResponse,
  type InferenceRuntimeInfo,
  type MultiViewAnalysisSummary,
  type ReconstructionProviderInfo,
} from './schemas';
import type { PhotoViewAngle } from '../engine/PhotoTextureMapper';

export type ApiMode = 'live' | 'local';

export interface ApiResult<T> {
  data: T;
  apiMode: ApiMode;
}

export interface ReconstructAvatarInput {
  measurementsCm: BodyMeasurementsCm;
  skinToneHex: string;
  photoFile?: File | null;
  frontFile?: File | null;
  sideFile?: File | null;
  backFile?: File | null;
  provider?: string | null;
}

export interface ResizeImageOptions {
  maxDimension?: number;
  maxBytes?: number;
  initialQuality?: number;
}

export const DEFAULT_RECONSTRUCTION_PROVIDERS: readonly ReconstructionProviderInfo[] = [
  {
    id: 'local_smplx',
    name: '로컬 SMPL-X 파이프라인',
    kind: 'local',
    configured: true,
    supportsMultiView: true,
    supportsCustomGlb: false,
    description: '기본 내장 체형 복원 및 3면 실루엣·컬러 분석 엔진 (오프라인 폴백 지원)',
  },
  {
    id: 'external_http',
    name: '외부 AI 3D 복원 API',
    kind: 'external_http',
    configured: false,
    supportsMultiView: true,
    supportsCustomGlb: true,
    description: '고정밀 3면 GLB 생성용 외부 HTTPS 추론 API 어댑터 (미설정 시 로컬 폴백)',
  },
] as const;

export interface SaveOutfitInput {
  name: string;
  stateJson: OutfitState;
  avatarJobId?: string | null;
}

export const LOCAL_STORAGE_OUTFITS_KEY = 'total_coordination_saved_outfits_v1';

const DEFAULT_API_BASE_URL = 'http://localhost:8000';

const catalogListSchema = z.array(catalogItemSchema);
const savedOutfitListSchema = z.array(savedOutfitRecordSchema);
const providerListSchema = z.array(reconstructionProviderInfoSchema);

interface LocalMockJobEntry {
  jobId: string;
  pollCount: number;
  profile: AvatarProfile;
  providerId: string;
  multiViewAnalysis: MultiViewAnalysisSummary | null;
  createdAt: string;
}

const localMockJobs = new Map<string, LocalMockJobEntry>();

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }
  return false;
}

/**
 * 외부 커스텀 GLB URL이 안전한 HTTPS 공개 주소인지 검증한다.
 */
export function isSafeCustomGlbUrl(url: string | null | undefined): url is string {
  if (!url || typeof url !== 'string') {
    return false;
  }
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지 디코딩에 실패했습니다.'));
    img.src = src;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function replaceFileExtension(name: string, ext: string): string {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx > 0) {
    return `${name.slice(0, dotIdx)}${ext}`;
  }
  return `${name}${ext}`;
}

/**
 * Vercel 4.5MB 페이로드 한도를 초과하지 않도록 업로드 이미지를 안전하게 리사이즈/압축한다.
 * Canvas/디코딩을 지원하지 않는 환경(jsdom 등)에서는 원본 파일을 그대로 반환한다.
 */
export async function resizeImageForUpload(
  file: File,
  options?: ResizeImageOptions,
): Promise<File> {
  const maxDimension = options?.maxDimension ?? 1024;
  const maxBytes = options?.maxBytes ?? 900 * 1024;
  const initialQuality = options?.initialQuality ?? 0.85;

  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof Image === 'undefined'
  ) {
    return file;
  }

  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(file);
    const img = await loadImageElement(objectUrl);
    const naturalWidth = img.naturalWidth || img.width;
    const naturalHeight = img.naturalHeight || img.height;

    if (naturalWidth <= 0 || naturalHeight <= 0) {
      return file;
    }

    const largestSide = Math.max(naturalWidth, naturalHeight);
    const isAlreadyCompactFormat = file.type === 'image/jpeg' || file.type === 'image/webp';
    if (largestSide <= maxDimension && file.size <= maxBytes && isAlreadyCompactFormat) {
      return file;
    }

    const ratio = largestSide > maxDimension ? maxDimension / largestSide : 1;
    const targetWidth = Math.max(1, Math.round(naturalWidth * ratio));
    const targetHeight = Math.max(1, Math.round(naturalHeight * ratio));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return file;
    }

    const targetMime = file.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    if (targetMime === 'image/jpeg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetWidth, targetHeight);
    }
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const qualities = [initialQuality, 0.72, 0.6, 0.48];
    let bestBlob: Blob | null = null;

    for (const quality of qualities) {
      const candidate = await canvasToBlob(canvas, targetMime, quality);
      if (!candidate) {
        break;
      }
      bestBlob = candidate;
      if (candidate.size <= maxBytes) {
        break;
      }
    }

    if (!bestBlob || bestBlob.size === 0) {
      return file;
    }

    if (bestBlob.size >= file.size && largestSide <= maxDimension) {
      return file;
    }

    const ext = targetMime === 'image/webp' ? '.webp' : '.jpg';
    const nextName = replaceFileExtension(file.name, ext);
    return new File([bestBlob], nextName, {
      type: targetMime,
      lastModified: file.lastModified,
    });
  } catch {
    return file;
  } finally {
    if (objectUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }
  return DEFAULT_API_BASE_URL;
}

export function resetLocalMockJobs(): void {
  localMockJobs.clear();
}

function generateUuid(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  // RFC 4122 v4 fallback for environments without crypto.randomUUID
  const hex = '0123456789abcdef';
  const segments = [8, 4, 4, 4, 12];
  return segments
    .map((len, segIdx) => {
      let out = '';
      for (let i = 0; i < len; i += 1) {
        if (segIdx === 2 && i === 0) {
          out += '4';
        } else if (segIdx === 3 && i === 0) {
          out += hex[(Math.floor(Math.random() * 4) + 8) % 16];
        } else {
          out += hex[Math.floor(Math.random() * 16)];
        }
      }
      return out;
    })
    .join('-');
}

function buildAuthHeaders(accessToken?: string | null): Record<string, string> {
  if (accessToken && accessToken.trim().length > 0) {
    return { Authorization: `Bearer ${accessToken}` };
  }
  return {};
}

function isNetworkUnavailableError(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true;
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  return false;
}

function isTransientGatewayStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

function buildHttpError(actionLabel: string, status: number): Error {
  if (status === 401) {
    return new Error(
      `${actionLabel} 실패: 로그인이 필요하거나 세션이 만료되었습니다. 다시 로그인해 주세요. (HTTP 401)`,
    );
  }
  if (status === 403) {
    return new Error(`${actionLabel} 실패: 접근 권한이 없습니다. (HTTP 403)`);
  }
  if (status === 404) {
    return new Error(`${actionLabel} 실패: 요청한 대상을 찾을 수 없습니다. (HTTP 404)`);
  }
  if (status === 429) {
    return new Error(
      `${actionLabel} 실패: 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요. (HTTP 429)`,
    );
  }
  return new Error(`${actionLabel}에 실패했습니다. (HTTP ${status})`);
}

function readLocalOutfits(): SavedOutfitRecord[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return [];
    }
    const raw = window.localStorage.getItem(LOCAL_STORAGE_OUTFITS_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    const validated = savedOutfitListSchema.safeParse(parsed);
    return validated.success ? validated.data : [];
  } catch {
    return [];
  }
}

function writeLocalOutfits(records: SavedOutfitRecord[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(LOCAL_STORAGE_OUTFITS_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage quota or private-mode access errors
  }
}

function createLocalMockJob(input: ReconstructAvatarInput): ExtendedAvatarJobResponse {
  const validMeasurements = bodyMeasurementsSchema.parse(input.measurementsCm);
  const validSkinTone = hexColorSchema.parse(input.skinToneHex);
  const now = new Date().toISOString();
  const jobId = `local-${generateUuid()}`;
  const smplxBetas = measurementsToBetas(validMeasurements);
  const morphWeights = betasToMorphWeights(smplxBetas);
  const providerId = input.provider?.trim() || 'local_smplx';

  const viewsProvided: PhotoViewAngle[] = [];
  if (input.frontFile || input.photoFile) {
    viewsProvided.push('front');
  }
  if (input.sideFile) {
    viewsProvided.push('side');
  }
  if (input.backFile) {
    viewsProvided.push('back');
  }

  const multiViewAnalysis: MultiViewAnalysisSummary | null =
    viewsProvided.length > 0
      ? {
          viewsProvided,
          estimatedSkinToneHex: validSkinTone,
          estimatedHairColorHex: '#2C1E1A',
          silhouetteConfidence: Math.min(0.95, 0.55 + viewsProvided.length * 0.12),
          estimatedMeasurementsCm: validMeasurements,
        }
      : null;

  const profile: AvatarProfile = {
    avatarId: generateUuid(),
    measurementsCm: validMeasurements,
    smplxBetas,
    morphWeights,
    skinToneHex: validSkinTone,
    inferenceMode: 'mock',
    createdAt: now,
  };

  localMockJobs.set(jobId, {
    jobId,
    pollCount: 0,
    profile,
    providerId,
    multiViewAnalysis,
    createdAt: now,
  });

  return avatarJobResponseSchema.parse({
    jobId,
    status: 'queued',
    progress: 15,
    inferenceMode: 'mock',
    providerId,
    customAvatarGlbUrl: null,
    multiViewAnalysis,
    result: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  });
}

function advanceLocalMockJob(jobId: string): ExtendedAvatarJobResponse {
  const now = new Date().toISOString();
  const entry = localMockJobs.get(jobId);
  if (!entry) {
    return avatarJobResponseSchema.parse({
      jobId,
      status: 'failed',
      progress: 0,
      inferenceMode: 'mock',
      providerId: 'local_smplx',
      customAvatarGlbUrl: null,
      multiViewAnalysis: null,
      result: null,
      errorMessage: '로컬 복원 작업을 찾을 수 없습니다.',
      createdAt: now,
      updatedAt: now,
    });
  }

  entry.pollCount += 1;

  if (entry.pollCount === 1) {
    return avatarJobResponseSchema.parse({
      jobId: entry.jobId,
      status: 'processing',
      progress: 65,
      inferenceMode: 'mock',
      providerId: entry.providerId,
      customAvatarGlbUrl: null,
      multiViewAnalysis: entry.multiViewAnalysis,
      result: null,
      errorMessage: null,
      createdAt: entry.createdAt,
      updatedAt: now,
    });
  }

  return avatarJobResponseSchema.parse({
    jobId: entry.jobId,
    status: 'completed',
    progress: 100,
    inferenceMode: 'mock',
    providerId: entry.providerId,
    customAvatarGlbUrl: null,
    multiViewAnalysis: entry.multiViewAnalysis,
    result: entry.profile,
    errorMessage: null,
    createdAt: entry.createdAt,
    updatedAt: now,
  });
}

export async function fetchReconstructionProviders(
  accessToken?: string | null,
): Promise<ApiResult<ReconstructionProviderInfo[]>> {
  const url = `${getApiBaseUrl()}/api/v1/avatars/providers`;

  const fallback = (): ApiResult<ReconstructionProviderInfo[]> => ({
    data: DEFAULT_RECONSTRUCTION_PROVIDERS.map((provider) => ({ ...provider })),
    apiMode: 'local',
  });

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: buildAuthHeaders(accessToken),
    });

    if (!response.ok) {
      return fallback();
    }

    const payload: unknown = await response.json();
    const validated = providerListSchema.safeParse(payload);
    if (!validated.success || validated.data.length === 0) {
      return fallback();
    }
    return { data: validated.data, apiMode: 'live' };
  } catch {
    return fallback();
  }
}

export async function fetchInferenceRuntime(
  accessToken?: string | null,
): Promise<ApiResult<InferenceRuntimeInfo>> {
  const url = `${getApiBaseUrl()}/api/v1/avatars/runtime`;

  const localFallback = (reason: string): ApiResult<InferenceRuntimeInfo> => ({
    data: inferenceRuntimeResponseSchema.parse({
      configuredMode: 'mock',
      effectiveMode: 'mock',
      torchInstalled: false,
      cudaAvailable: false,
      cudaDeviceName: null,
      modelDirConfigured: false,
      weightsReady: false,
      modelFilesFound: [],
      fallbackReason: reason,
    }),
    apiMode: 'local',
  });

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: buildAuthHeaders(accessToken),
    });

    if (isTransientGatewayStatus(response.status) || !response.ok) {
      return localFallback(
        `백엔드 런타임 진단 응답 오류 (HTTP ${response.status}) — 로컬 Mock 모드로 동작합니다.`,
      );
    }

    const payload: unknown = await response.json();
    const validated = inferenceRuntimeResponseSchema.parse(payload);
    return { data: validated, apiMode: 'live' };
  } catch {
    return localFallback('백엔드 서버에 연결할 수 없어 로컬 Mock 모드로 동작 중입니다.');
  }
}

export async function reconstructAvatar(
  input: ReconstructAvatarInput,
  accessToken?: string | null,
): Promise<ApiResult<ExtendedAvatarJobResponse>> {
  const validMeasurements = bodyMeasurementsSchema.parse(input.measurementsCm);
  const validSkinTone = hexColorSchema.parse(input.skinToneHex);

  const url = `${getApiBaseUrl()}/api/v1/avatars/reconstruct`;
  const hasFiles = Boolean(
    input.photoFile || input.frontFile || input.sideFile || input.backFile,
  );

  try {
    let response: Response;
    if (hasFiles) {
      const formData = new FormData();
      if (input.photoFile) {
        const resizedPhoto = await resizeImageForUpload(input.photoFile);
        formData.append('file', resizedPhoto);
      }
      if (input.frontFile) {
        const resizedFront = await resizeImageForUpload(input.frontFile);
        formData.append('frontFile', resizedFront);
      }
      if (input.sideFile) {
        const resizedSide = await resizeImageForUpload(input.sideFile);
        formData.append('sideFile', resizedSide);
      }
      if (input.backFile) {
        const resizedBack = await resizeImageForUpload(input.backFile);
        formData.append('backFile', resizedBack);
      }
      if (input.provider && input.provider.trim().length > 0) {
        formData.append('provider', input.provider.trim());
      }
      formData.append('measurementsCm', JSON.stringify(validMeasurements));
      formData.append('skinToneHex', validSkinTone);
      formData.append('height', String(validMeasurements.height));
      formData.append('chest', String(validMeasurements.chest));
      formData.append('waist', String(validMeasurements.waist));
      formData.append('hip', String(validMeasurements.hip));
      formData.append('shoulderWidth', String(validMeasurements.shoulderWidth));

      response = await fetch(url, {
        method: 'POST',
        headers: buildAuthHeaders(accessToken),
        body: formData,
      });
    } else {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...buildAuthHeaders(accessToken),
        },
        body: JSON.stringify({
          measurementsCm: validMeasurements,
          skinToneHex: validSkinTone,
          ...(input.provider && input.provider.trim().length > 0
            ? { provider: input.provider.trim() }
            : {}),
        }),
      });
    }

    if (isTransientGatewayStatus(response.status)) {
      return { data: createLocalMockJob(input), apiMode: 'local' };
    }

    if (!response.ok) {
      throw buildHttpError('아바타 복원 요청', response.status);
    }

    const payload: unknown = await response.json();
    const validated = avatarJobResponseSchema.parse(payload);
    return { data: validated, apiMode: 'live' };
  } catch (error) {
    if (isNetworkUnavailableError(error)) {
      return { data: createLocalMockJob(input), apiMode: 'local' };
    }
    throw error;
  }
}

export async function getAvatarJob(
  jobId: string,
  accessToken?: string | null,
): Promise<ApiResult<ExtendedAvatarJobResponse>> {
  if (jobId.startsWith('local-')) {
    return { data: advanceLocalMockJob(jobId), apiMode: 'local' };
  }

  const url = `${getApiBaseUrl()}/api/v1/avatars/jobs/${encodeURIComponent(jobId)}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: buildAuthHeaders(accessToken),
    });

    if (isTransientGatewayStatus(response.status)) {
      throw buildHttpError('아바타 복원 상태 조회', response.status);
    }

    if (!response.ok) {
      throw buildHttpError('아바타 복원 상태 조회', response.status);
    }

    const payload: unknown = await response.json();
    const validated = avatarJobResponseSchema.parse(payload);
    return { data: validated, apiMode: 'live' };
  } catch (error) {
    if (isNetworkUnavailableError(error)) {
      throw new Error(
        '아바타 복원 상태 조회 실패: 백엔드 서버에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.',
      );
    }
    throw error;
  }
}

export async function fetchCatalog(
  category?: CatalogCategory,
  accessToken?: string | null,
): Promise<ApiResult<CatalogItem[]>> {
  const query = category ? `?category=${encodeURIComponent(category)}` : '';
  const url = `${getApiBaseUrl()}/api/v1/catalog${query}`;

  const fallback = (): ApiResult<CatalogItem[]> => {
    const items = category
      ? DEFAULT_CATALOG_ITEMS.filter((item) => item.category === category)
      : [...DEFAULT_CATALOG_ITEMS];
    return { data: items.map((item) => ({ ...item })), apiMode: 'local' };
  };

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: buildAuthHeaders(accessToken),
    });

    if (isTransientGatewayStatus(response.status)) {
      return fallback();
    }

    if (!response.ok) {
      throw buildHttpError('카탈로그 조회', response.status);
    }

    const payload: unknown = await response.json();
    const validated = catalogListSchema.parse(payload);
    return { data: validated, apiMode: 'live' };
  } catch (error) {
    if (isNetworkUnavailableError(error)) {
      return fallback();
    }
    throw error;
  }
}

export async function listOutfits(
  accessToken?: string | null,
): Promise<ApiResult<SavedOutfitRecord[]>> {
  const url = `${getApiBaseUrl()}/api/v1/outfits`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: buildAuthHeaders(accessToken),
    });

    if (isTransientGatewayStatus(response.status)) {
      return { data: readLocalOutfits(), apiMode: 'local' };
    }

    if (!response.ok) {
      throw buildHttpError('저장된 코디 목록 조회', response.status);
    }

    const payload: unknown = await response.json();
    const validated = savedOutfitListSchema.parse(payload);
    return { data: validated, apiMode: 'live' };
  } catch (error) {
    if (isNetworkUnavailableError(error)) {
      return { data: readLocalOutfits(), apiMode: 'local' };
    }
    throw error;
  }
}

export async function saveOutfit(
  input: SaveOutfitInput,
  accessToken?: string | null,
): Promise<ApiResult<SavedOutfitRecord>> {
  const validState = outfitStateSchema.parse({
    ...cloneOutfitState(input.stateJson),
    outfitName: input.name.trim() || input.stateJson.outfitName,
  });
  const outfitName = validState.outfitName;

  const saveLocally = (): ApiResult<SavedOutfitRecord> => {
    const now = new Date().toISOString();
    const record = savedOutfitRecordSchema.parse({
      id: `local-outfit-${generateUuid()}`,
      userId: null,
      avatarJobId: input.avatarJobId ?? null,
      name: outfitName,
      stateJson: validState,
      createdAt: now,
      updatedAt: now,
    });
    const current = readLocalOutfits();
    const updated = [record, ...current];
    writeLocalOutfits(updated);
    return { data: record, apiMode: 'local' };
  };

  const url = `${getApiBaseUrl()}/api/v1/outfits`;
  const liveAvatarJobId =
    input.avatarJobId && !input.avatarJobId.startsWith('local-') ? input.avatarJobId : null;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeaders(accessToken),
      },
      body: JSON.stringify({
        name: outfitName,
        stateJson: validState,
        avatarJobId: liveAvatarJobId,
      }),
    });

    if (isTransientGatewayStatus(response.status)) {
      return saveLocally();
    }

    if (!response.ok) {
      throw buildHttpError('코디 저장', response.status);
    }

    const payload: unknown = await response.json();
    const validated = savedOutfitRecordSchema.parse(payload);
    return { data: validated, apiMode: 'live' };
  } catch (error) {
    if (isNetworkUnavailableError(error)) {
      return saveLocally();
    }
    throw error;
  }
}

export async function deleteOutfit(
  outfitId: string,
  accessToken?: string | null,
): Promise<ApiResult<{ deleted: true; id: string }>> {
  const deleteLocally = (): ApiResult<{ deleted: true; id: string }> => {
    const filtered = readLocalOutfits().filter((item) => item.id !== outfitId);
    writeLocalOutfits(filtered);
    return { data: { deleted: true, id: outfitId }, apiMode: 'local' };
  };

  if (outfitId.startsWith('local-outfit-')) {
    return deleteLocally();
  }

  const url = `${getApiBaseUrl()}/api/v1/outfits/${encodeURIComponent(outfitId)}`;

  try {
    const response = await fetch(url, {
      method: 'DELETE',
      headers: buildAuthHeaders(accessToken),
    });

    if (isTransientGatewayStatus(response.status)) {
      return deleteLocally();
    }

    if (!response.ok) {
      throw buildHttpError('코디 삭제', response.status);
    }

    return { data: { deleted: true, id: outfitId }, apiMode: 'live' };
  } catch (error) {
    if (isNetworkUnavailableError(error)) {
      return deleteLocally();
    }
    throw error;
  }
}
