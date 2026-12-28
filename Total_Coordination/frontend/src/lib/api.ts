import { z } from 'zod';
import {
  DEFAULT_CATALOG_ITEMS,
  type AvatarJobResponse,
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
  savedOutfitRecordSchema,
  type InferenceRuntimeInfo,
} from './schemas';

export type ApiMode = 'live' | 'local';

export interface ApiResult<T> {
  data: T;
  apiMode: ApiMode;
}

export interface ReconstructAvatarInput {
  measurementsCm: BodyMeasurementsCm;
  skinToneHex: string;
  photoFile?: File | null;
}

export interface SaveOutfitInput {
  name: string;
  stateJson: OutfitState;
  avatarJobId?: string | null;
}

export const LOCAL_STORAGE_OUTFITS_KEY = 'total_coordination_saved_outfits_v1';

const DEFAULT_API_BASE_URL = 'http://localhost:8000';

const catalogListSchema = z.array(catalogItemSchema);
const savedOutfitListSchema = z.array(savedOutfitRecordSchema);

interface LocalMockJobEntry {
  jobId: string;
  pollCount: number;
  profile: AvatarProfile;
  createdAt: string;
}

const localMockJobs = new Map<string, LocalMockJobEntry>();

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

function createLocalMockJob(input: ReconstructAvatarInput): AvatarJobResponse {
  const validMeasurements = bodyMeasurementsSchema.parse(input.measurementsCm);
  const validSkinTone = hexColorSchema.parse(input.skinToneHex);
  const now = new Date().toISOString();
  const jobId = `local-${generateUuid()}`;
  const smplxBetas = measurementsToBetas(validMeasurements);
  const morphWeights = betasToMorphWeights(smplxBetas);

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
    createdAt: now,
  });

  return avatarJobResponseSchema.parse({
    jobId,
    status: 'queued',
    progress: 15,
    inferenceMode: 'mock',
    result: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  });
}

function advanceLocalMockJob(jobId: string): AvatarJobResponse {
  const now = new Date().toISOString();
  const entry = localMockJobs.get(jobId);
  if (!entry) {
    return avatarJobResponseSchema.parse({
      jobId,
      status: 'failed',
      progress: 0,
      inferenceMode: 'mock',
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
    result: entry.profile,
    errorMessage: null,
    createdAt: entry.createdAt,
    updatedAt: now,
  });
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
): Promise<ApiResult<AvatarJobResponse>> {
  const validMeasurements = bodyMeasurementsSchema.parse(input.measurementsCm);
  const validSkinTone = hexColorSchema.parse(input.skinToneHex);

  const url = `${getApiBaseUrl()}/api/v1/avatars/reconstruct`;

  try {
    let response: Response;
    if (input.photoFile) {
      const formData = new FormData();
      formData.append('file', input.photoFile);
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
): Promise<ApiResult<AvatarJobResponse>> {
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
