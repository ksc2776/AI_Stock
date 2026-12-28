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
});
