import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_AVATAR_PROFILE,
  DEFAULT_CATALOG_ITEMS,
  DEFAULT_OUTFIT_STATE,
} from '@contracts/catalog_types';
import type { ExtendedSceneCanvasProps } from '../../engine/SceneCanvas';
import { DEFAULT_PHOTO_ADJUSTMENTS } from '../../engine/PhotoTextureMapper';
import { cloneAvatarProfile, cloneOutfitState } from '../../lib/schemas';
import { useCoordinatorStore } from '../../store/useCoordinatorStore';
import { CameraCaptureModal } from '../avatar-setup/CameraCaptureModal';

vi.mock('../../engine/SceneCanvas', () => ({
  SceneCanvas: ({
    cameraPreset,
    livingMotionEnabled,
    photoTextures,
    customAvatarGlbUrl,
  }: ExtendedSceneCanvasProps) => (
    <div
      data-testid="mock-scene-canvas"
      data-camera-preset={cameraPreset}
      data-living-motion={String(Boolean(livingMotionEnabled))}
      data-front-url={photoTextures?.frontUrl ?? ''}
      data-side-url={photoTextures?.sideUrl ?? ''}
      data-back-url={photoTextures?.backUrl ?? ''}
      data-custom-glb={customAvatarGlbUrl ?? ''}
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
    photoTextures: {
      frontUrl: null,
      sideUrl: null,
      backUrl: null,
      adjustments: { ...DEFAULT_PHOTO_ADJUSTMENTS },
    },
    livingMotionEnabled: true,
    customAvatarGlbUrl: null,
    isGuest: true,
    userEmail: null,
    accessToken: null,
    isSceneLoading: false,
    sceneError: null,
    apiMode: 'local',
    lastValidationError: null,
  });
}

describe('Multi-view capture, face mapping adjustments, providers & living motion', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const originalMediaDevices = navigator.mediaDevices;
  let objectUrlSeq = 0;
  let revokeSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    resetStore();
    window.localStorage.clear();
    objectUrlSeq = 0;
    URL.createObjectURL = vi.fn(() => `blob:mock-photo-${++objectUrlSeq}`);
    revokeSpy = vi.fn();
    URL.revokeObjectURL = revokeSpy as unknown as typeof URL.revokeObjectURL;
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  });

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    vi.unstubAllGlobals();
  });

  it('uploads front, side, and back photos into store, maps to SceneCanvas, and revokes blob URLs on delete', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '아바타 복원' }));

    const frontFile = new File(['front-bytes'], 'front.png', { type: 'image/png' });
    const sideFile = new File(['side-bytes'], 'side.jpg', { type: 'image/jpeg' });
    const backFile = new File(['back-bytes'], 'back.webp', { type: 'image/webp' });

    fireEvent.change(screen.getByLabelText('정면 파일 선택'), { target: { files: [frontFile] } });
    fireEvent.change(screen.getByLabelText('측면 파일 선택'), { target: { files: [sideFile] } });
    fireEvent.change(screen.getByLabelText('뒷면 파일 선택'), { target: { files: [backFile] } });

    const textures = useCoordinatorStore.getState().photoTextures;
    expect(textures.frontUrl).toBe('blob:mock-photo-1');
    expect(textures.sideUrl).toBe('blob:mock-photo-2');
    expect(textures.backUrl).toBe('blob:mock-photo-3');

    const viewport = screen.getByTestId('mock-scene-canvas');
    expect(viewport).toHaveAttribute('data-front-url', 'blob:mock-photo-1');
    expect(viewport).toHaveAttribute('data-side-url', 'blob:mock-photo-2');
    expect(viewport).toHaveAttribute('data-back-url', 'blob:mock-photo-3');

    await user.click(screen.getByRole('button', { name: '측면 사진 삭제' }));
    expect(useCoordinatorStore.getState().photoTextures.sideUrl).toBeNull();
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-photo-2');
  });

  it('updates face mapping adjustments when a front photo is registered', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '아바타 복원' }));
    expect(screen.queryByTestId('face-mapping-adjustments')).not.toBeInTheDocument();

    const frontFile = new File(['front-bytes'], 'front.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('정면 파일 선택'), { target: { files: [frontFile] } });

    expect(screen.getByTestId('face-mapping-adjustments')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('얼굴 좌우 위치'), { target: { value: '0.12' } });
    fireEvent.change(screen.getByLabelText('얼굴 상하 위치'), { target: { value: '-0.08' } });
    fireEvent.change(screen.getByLabelText('얼굴 확대/축소'), { target: { value: '1.24' } });
    fireEvent.change(screen.getByLabelText('얼굴 블렌드 강도'), { target: { value: '0.66' } });
    await user.click(screen.getByLabelText('피부톤 자동 보정'));

    const adj = useCoordinatorStore.getState().photoTextures.adjustments;
    expect(adj.offsetX).toBeCloseTo(0.12, 2);
    expect(adj.offsetY).toBeCloseTo(-0.08, 2);
    expect(adj.scale).toBeCloseTo(1.24, 2);
    expect(adj.blendStrength).toBeCloseTo(0.66, 2);
    expect(adj.matchSkinTone).toBe(false);
    expect(adj.autoFit).toBe(true);

    await user.click(screen.getByLabelText('자동 크기 맞춤'));
    expect(useCoordinatorStore.getState().photoTextures.adjustments.autoFit).toBe(false);

    await user.click(screen.getByRole('button', { name: '자동 맞춤 재적용' }));
    const resetAdj = useCoordinatorStore.getState().photoTextures.adjustments;
    expect(resetAdj.autoFit).toBe(true);
    expect(resetAdj.offsetX).toBeCloseTo(0, 2);
    expect(resetAdj.offsetY).toBeCloseTo(0, 2);
    expect(resetAdj.scale).toBeCloseTo(1, 2);
    expect(resetAdj.blendStrength).toBeCloseTo(0.88, 2);
    expect(resetAdj.matchSkinTone).toBe(true);
  });

  it('toggles living motion state from viewport preset bar', async () => {
    const user = userEvent.setup();
    render(<App />);

    const viewport = screen.getByTestId('mock-scene-canvas');
    expect(viewport).toHaveAttribute('data-living-motion', 'true');

    const toggleButton = screen.getByRole('button', { name: '생동감 모션 토글' });
    expect(toggleButton).toHaveAttribute('aria-pressed', 'true');
    expect(toggleButton).toHaveTextContent('생동감 ON');

    await user.click(toggleButton);
    expect(useCoordinatorStore.getState().livingMotionEnabled).toBe(false);
    expect(viewport).toHaveAttribute('data-living-motion', 'false');
    expect(toggleButton).toHaveTextContent('생동감 OFF');
  });

  it('shows Korean fallback error in CameraCaptureModal when camera API is unsupported', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: undefined,
    });

    const onSwitchToUpload = vi.fn();
    const onClose = vi.fn();

    render(
      <CameraCaptureModal
        isOpen
        view="front"
        onClose={onClose}
        onCapture={vi.fn()}
        onSwitchToUpload={onSwitchToUpload}
      />,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog.parentElement).toBe(document.body);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        '카메라 촬영을 지원하지 않습니다',
      );
    });

    await userEvent.setup().click(screen.getByRole('button', { name: '파일 업로드로 전환' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSwitchToUpload).toHaveBeenCalledTimes(1);
  });

  it('stops all camera MediaStream tracks when CameraCaptureModal unmounts', async () => {
    const stopTrackSpy = vi.fn();
    const fakeStream = {
      getTracks: () => [{ stop: stopTrackSpy }],
    } as unknown as MediaStream;

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(fakeStream),
      },
    });
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);

    const { unmount } = render(
      <CameraCaptureModal isOpen view="side" onClose={vi.fn()} onCapture={vi.fn()} />,
    );

    await waitFor(() => {
      expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    });

    unmount();
    playSpy.mockRestore();
    expect(stopTrackSpy).toHaveBeenCalledTimes(1);
  });

  it('renders reconstruction providers list, applies estimated hair color, and propagates safe customAvatarGlbUrl', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/avatars/providers')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              id: 'local_smplx',
              name: '로컬 SMPL-X 파이프라인',
              kind: 'local',
              configured: true,
              supportsMultiView: true,
              supportsCustomGlb: false,
              description: '로컬 기본 파이프라인',
            },
            {
              id: 'external_http',
              name: '외부 GPU 3D API',
              kind: 'external_http',
              configured: true,
              supportsMultiView: true,
              supportsCustomGlb: true,
              description: '고정밀 GLB 복원 API',
            },
          ],
        };
      }
      if (url.endsWith('/api/v1/avatars/runtime')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            configuredMode: 'mock',
            effectiveMode: 'mock',
            torchInstalled: false,
            cudaAvailable: false,
            cudaDeviceName: null,
            modelDirConfigured: false,
            weightsReady: false,
            modelFilesFound: [],
            fallbackReason: null,
          }),
        };
      }
      if (url.endsWith('/api/v1/avatars/reconstruct')) {
        return {
          ok: true,
          status: 202,
          json: async () => ({
            jobId: '33333333-3333-4333-8333-333333333333',
            status: 'completed',
            progress: 100,
            inferenceMode: 'mock',
            providerId: 'external_http',
            customAvatarGlbUrl: 'https://cdn.example.com/avatars/custom.glb',
            multiViewAnalysis: {
              viewsProvided: ['front', 'side'],
              estimatedSkinToneHex: '#D8AC8B',
              estimatedHairColorHex: '#5A3825',
              silhouetteConfidence: 0.86,
              estimatedMeasurementsCm: null,
            },
            result: cloneAvatarProfile(DEFAULT_AVATAR_PROFILE),
            errorMessage: null,
            createdAt: '2026-12-29T00:00:00.000Z',
            updatedAt: '2026-12-29T00:00:00.000Z',
          }),
        };
      }
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: '아바타 복원' }));

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /외부 GPU 3D API/ })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('radio', { name: /외부 GPU 3D API/ }));
    await user.click(screen.getByRole('button', { name: '3D 아바타 복원' }));

    await waitFor(() => {
      expect(screen.getByTestId('multiview-analysis-card')).toBeInTheDocument();
    });
    expect(screen.getByText('신뢰도 86%')).toBeInTheDocument();
    expect(screen.getByTestId('mock-scene-canvas')).toHaveAttribute(
      'data-custom-glb',
      'https://cdn.example.com/avatars/custom.glb',
    );

    await user.click(screen.getByRole('button', { name: '추정 헤어 컬러 적용' }));
    expect(useCoordinatorStore.getState().outfit.parts.hair?.colorHex).toBe('#5A3825');
  });
});
