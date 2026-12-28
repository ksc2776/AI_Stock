import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AVATAR_PROFILE,
  DEFAULT_CATALOG_ITEMS,
  DEFAULT_OUTFIT_STATE,
  type SceneCanvasProps,
} from '@contracts/catalog_types';
import { cloneAvatarProfile, cloneOutfitState } from '../../lib/schemas';
import { useCoordinatorStore } from '../../store/useCoordinatorStore';

vi.mock('../../engine/SceneCanvas', () => ({
  SceneCanvas: ({ cameraPreset, outfit, avatar }: SceneCanvasProps) => (
    <div
      data-testid="mock-scene-canvas"
      data-camera-preset={cameraPreset}
      data-hair-item={outfit.parts.hair?.itemId ?? 'none'}
      data-height={String(avatar.measurementsCm.height)}
    >
      Mock 3D Viewport
    </div>
  ),
}));

import App from '../../App';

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
    lastCompletedAvatarJobId: null,
    isGuest: true,
    userEmail: null,
    accessToken: null,
    isSceneLoading: false,
    sceneError: null,
    apiMode: 'local',
    lastValidationError: null,
  });
}

describe('App UI panels & store integration', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    resetStore();
    window.localStorage.clear();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('switches across all 5 wardrobe category tabs and updates makeup & accessories', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(screen.getByTestId('mock-scene-canvas')).toBeInTheDocument();

    // Camera preset switch
    await user.click(screen.getByRole('button', { name: '얼굴' }));
    expect(screen.getByTestId('mock-scene-canvas')).toHaveAttribute('data-camera-preset', 'face');

    // Default tab is clothing showing top and bottom sections
    expect(screen.getByRole('heading', { name: '상의' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '하의' })).toBeInTheDocument();

    // Switch to 미용 (makeup) tab and adjust lip gloss
    await user.click(screen.getByRole('tab', { name: '미용' }));
    expect(screen.getByText('파운데이션 (Foundation)')).toBeInTheDocument();
    expect(screen.getByText('립 & 글로스 (Lip)')).toBeInTheDocument();
    expect(screen.getByText('블러셔 (Blush)')).toBeInTheDocument();
    expect(screen.getByText('아이섀도우 (Eyeshadow)')).toBeInTheDocument();

    const lipGlossSlider = screen.getByLabelText('립 광택');
    fireEvent.change(lipGlossSlider, { target: { value: '0.85' } });
    expect(useCoordinatorStore.getState().outfit.makeup.lip.gloss).toBeCloseTo(0.85, 2);

    // Switch to 헤어 (hair) tab and equip long wave
    await user.click(screen.getByRole('tab', { name: '헤어' }));
    await user.click(screen.getByRole('button', { name: /롱 웨이브 헤어/ }));
    expect(screen.getByTestId('mock-scene-canvas')).toHaveAttribute('data-hair-item', 'hair_long_01');

    // Switch to 신발 (shoes) tab
    await user.click(screen.getByRole('tab', { name: '신발' }));
    expect(screen.getByText('클래식 페니 로퍼')).toBeInTheDocument();

    // Switch to 악세서리 (accessory) tab and toggle multi-slot item
    await user.click(screen.getByRole('tab', { name: '악세서리' }));
    await user.click(screen.getByRole('button', { name: /라운드 메탈 아이웨어/ }));
    expect(useCoordinatorStore.getState().outfit.parts.accessories).toHaveLength(2);
    expect(screen.getByText('2개 착용 중')).toBeInTheDocument();
  });

  it('controls body measurements on the avatar setup tab', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '아바타 복원' }));
    expect(screen.getByText('실시간 신체 치수 (cm)')).toBeInTheDocument();

    const heightSlider = screen.getByLabelText('신장');
    fireEvent.change(heightSlider, { target: { value: '180' } });

    expect(useCoordinatorStore.getState().avatar.measurementsCm.height).toBe(180);
    expect(screen.getByTestId('mock-scene-canvas')).toHaveAttribute('data-height', '180');
    expect(screen.getByText('3D 아바타 복원')).toBeInTheDocument();

    // 네트워크 단절 시 안전한 로컬 Mock 런타임 진단 카드 폴백 표시
    await waitFor(() => {
      expect(screen.getByText('추론 엔진 런타임 상태')).toBeInTheDocument();
      expect(screen.getByTestId('runtime-mode-badge')).toHaveTextContent('MOCK');
    });
  });

  it('displays live CUDA runtime diagnostics and refreshes on demand in AvatarSetupPanel', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        configuredMode: 'auto',
        effectiveMode: 'cuda',
        torchInstalled: true,
        cudaAvailable: true,
        cudaDeviceName: 'NVIDIA RTX 4090',
        modelDirConfigured: true,
        weightsReady: true,
        modelFilesFound: ['SMPLX_NEUTRAL.npz'],
        fallbackReason: null,
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '아바타 복원' }));

    await waitFor(() => {
      expect(screen.getByTestId('runtime-mode-badge')).toHaveTextContent('CUDA');
    });
    expect(screen.getByText('설치됨')).toBeInTheDocument();
    expect(screen.getByText('준비됨 (1개)')).toBeInTheDocument();
    expect(screen.getByText('NVIDIA RTX 4090')).toBeInTheDocument();

    const callsBeforeRefresh = fetchMock.mock.calls.length;
    await user.click(screen.getByRole('button', { name: '런타임 상태 새로고침' }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBeforeRefresh);
    });
  });

  it('saves, resets, loads, and deletes outfits via the outfits panel', async () => {
    const user = userEvent.setup();
    render(<App />);

    // Equip a distinctive hair part first
    await user.click(screen.getByRole('tab', { name: '헤어' }));
    await user.click(screen.getByRole('button', { name: /롱 웨이브 헤어/ }));

    // Open outfits tab
    await user.click(screen.getByRole('button', { name: '저장된 코디' }));
    const nameInput = screen.getByLabelText('코디 이름');
    await user.clear(nameInput);
    await user.type(nameInput, '가을 아틀리에 룩');
    await user.click(screen.getByRole('button', { name: '코디 저장' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 4, name: '가을 아틀리에 룩' })).toBeInTheDocument();
    });

    // Reset outfit
    await user.click(screen.getByRole('button', { name: '초기화' }));
    expect(useCoordinatorStore.getState().outfit.parts.hair?.itemId).toBe('hair_bob_01');

    // Load saved outfit back
    await user.click(screen.getByRole('button', { name: '불러오기' }));
    expect(useCoordinatorStore.getState().outfit.parts.hair?.itemId).toBe('hair_long_01');

    // Delete saved outfit
    await user.click(screen.getByRole('button', { name: '가을 아틀리에 룩 삭제' }));
    await waitFor(() => {
      expect(screen.getByText('아직 저장된 코디가 없습니다.')).toBeInTheDocument();
    });
  });

  it('opens auth modal and displays guest prototype notice when Supabase env is unset', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '로그인' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('게스트 프로토타입 모드 안내')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '게스트로 계속 체험하기' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('displays Korean 401 session-expired alert when saving an outfit fails with HTTP 401', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'Unauthorized' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '저장된 코디' }));
    await user.click(screen.getByRole('button', { name: '코디 저장' }));

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(
        alerts.some(
          (el) =>
            el.tagName === 'P' &&
            el.textContent?.includes(
              '코디 저장 실패: 로그인이 필요하거나 세션이 만료되었습니다. 다시 로그인해 주세요. (HTTP 401)',
            ),
        ),
      ).toBe(true);
    });
  });

  it('displays Korean 429 rate-limit alert when saving an outfit fails with HTTP 429', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ detail: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '저장된 코디' }));
    await user.click(screen.getByRole('button', { name: '코디 저장' }));

    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(
        alerts.some(
          (el) =>
            el.tagName === 'P' &&
            el.textContent?.includes(
              '코디 저장 실패: 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요. (HTTP 429)',
            ),
        ),
      ).toBe(true);
    });
  });

  it('forwards completed avatarJobId in saveOutfit request body', async () => {
    const completedJobId = '11111111-1111-4111-8111-111111111111';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/outfits') && init?.method === 'POST') {
        const parsedBody = JSON.parse(String(init.body)) as {
          name: string;
          stateJson: unknown;
          avatarJobId: string | null;
        };
        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: '22222222-2222-4222-8222-222222222222',
            userId: null,
            avatarJobId: parsedBody.avatarJobId,
            name: parsedBody.name,
            stateJson: parsedBody.stateJson,
            createdAt: '2026-12-28T00:00:00.000Z',
            updatedAt: '2026-12-28T00:00:00.000Z',
          }),
        };
      }
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);

    useCoordinatorStore.getState().setActiveJob({
      jobId: completedJobId,
      status: 'completed',
      progress: 100,
      inferenceMode: 'mock',
      result: cloneAvatarProfile(DEFAULT_AVATAR_PROFILE),
      errorMessage: null,
      createdAt: '2026-12-28T00:00:00.000Z',
      updatedAt: '2026-12-28T00:00:00.000Z',
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '저장된 코디' }));
    await user.click(screen.getByRole('button', { name: '코디 저장' }));

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).endsWith('/api/v1/outfits') && init?.method === 'POST',
      );
      expect(postCall).toBeDefined();
      const body = JSON.parse(String(postCall?.[1]?.body)) as { avatarJobId: string | null };
      expect(body.avatarJobId).toBe(completedJobId);
    });
  });
});
