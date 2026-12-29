import { useCallback, useEffect, type ComponentType } from 'react';
import {
  Activity,
  AlertTriangle,
  Bookmark,
  Loader2,
  Lock,
  ScanFace,
  Sparkles,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { BASE_AVATAR_URL, type CameraPreset } from '@contracts/catalog_types';
import { SceneCanvas } from './engine/SceneCanvas';
import { AuthProvider, useAuth } from './features/auth/AuthContext';
import { AuthPanel } from './features/auth/AuthPanel';
import { ProtectedRoute } from './features/auth/ProtectedRoute';
import { AvatarSetupPanel } from './features/avatar-setup/AvatarSetupPanel';
import { OutfitsPanel } from './features/outfits/OutfitsPanel';
import { WardrobePanel } from './features/wardrobe/WardrobePanel';
import { useCoordinatorStore, type SidebarTab } from './store/useCoordinatorStore';

const SIDEBAR_TABS: readonly {
  id: SidebarTab;
  label: string;
  icon: ComponentType<{ className?: string }>;
  protected?: boolean;
}[] = [
  { id: 'wardrobe', label: '코디네이션', icon: Sparkles },
  { id: 'avatar', label: '아바타 복원', icon: ScanFace, protected: true },
  { id: 'outfits', label: '저장된 코디', icon: Bookmark, protected: true },
];

const CAMERA_PRESETS: readonly { id: CameraPreset; label: string }[] = [
  { id: 'full', label: '전신' },
  { id: 'upper', label: '상반신' },
  { id: 'face', label: '얼굴' },
];

function pathnameToTab(pathname: string): SidebarTab | null {
  switch (pathname) {
    case '/avatar':
      return 'avatar';
    case '/outfits':
      return 'outfits';
    case '/':
    case '/wardrobe':
      return 'wardrobe';
    default:
      return null;
  }
}

function tabToPathname(tab: SidebarTab): string {
  if (tab === 'avatar') {
    return '/avatar';
  }
  if (tab === 'outfits') {
    return '/outfits';
  }
  return '/';
}

function AtelierWorkspace() {
  const avatar = useCoordinatorStore((state) => state.avatar);
  const outfit = useCoordinatorStore((state) => state.outfit);
  const catalog = useCoordinatorStore((state) => state.catalog);
  const cameraPreset = useCoordinatorStore((state) => state.cameraPreset);
  const photoTextures = useCoordinatorStore((state) => state.photoTextures);
  const livingMotionEnabled = useCoordinatorStore((state) => state.livingMotionEnabled);
  const customAvatarGlbUrl = useCoordinatorStore((state) => state.customAvatarGlbUrl);
  const activeSidebarTab = useCoordinatorStore((state) => state.activeSidebarTab);
  const isSceneLoading = useCoordinatorStore((state) => state.isSceneLoading);
  const sceneError = useCoordinatorStore((state) => state.sceneError);
  const apiMode = useCoordinatorStore((state) => state.apiMode);
  const lastValidationError = useCoordinatorStore((state) => state.lastValidationError);

  const setCameraPreset = useCoordinatorStore((state) => state.setCameraPreset);
  const setLivingMotionEnabled = useCoordinatorStore((state) => state.setLivingMotionEnabled);
  const setActiveSidebarTab = useCoordinatorStore((state) => state.setActiveSidebarTab);
  const setSceneLoading = useCoordinatorStore((state) => state.setSceneLoading);
  const setSceneError = useCoordinatorStore((state) => state.setSceneError);
  const clearValidationError = useCoordinatorStore((state) => state.clearValidationError);
  const syncCatalog = useCoordinatorStore((state) => state.syncCatalog);
  const syncOutfits = useCoordinatorStore((state) => state.syncOutfits);

  const { isConfigured, isAuthenticated } = useAuth();

  const handleSelectTab = useCallback(
    (tab: SidebarTab) => {
      setActiveSidebarTab(tab);
      if (typeof window !== 'undefined') {
        const nextPath = tabToPathname(tab);
        if (window.location.pathname !== nextPath) {
          window.history.pushState({}, '', nextPath);
        }
      }
    },
    [setActiveSidebarTab],
  );

  useEffect(() => {
    void syncCatalog();
    if (!isConfigured || isAuthenticated) {
      void syncOutfits();
    }
  }, [isAuthenticated, isConfigured, syncCatalog, syncOutfits]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const initialTab = pathnameToTab(window.location.pathname);
    if (initialTab && initialTab !== useCoordinatorStore.getState().activeSidebarTab) {
      setActiveSidebarTab(initialTab);
    }

    const handlePopState = () => {
      const nextTab = pathnameToTab(window.location.pathname);
      if (nextTab) {
        setActiveSidebarTab(nextTab);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [setActiveSidebarTab]);

  const equippedCount =
    Number(outfit.parts.hair !== null) +
    Number(outfit.parts.top !== null) +
    Number(outfit.parts.bottom !== null) +
    Number(outfit.parts.shoes !== null) +
    outfit.parts.accessories.length;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#090b10] text-slate-100">
      {/* 상단 헤더 */}
      <header className="z-20 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-800/80 bg-[#0b0e15]/90 px-4 backdrop-blur-md lg:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-[#d4a574] to-[#8f653e] text-xs font-black tracking-tight text-slate-950 shadow-lg shadow-[#d4a574]/20">
            3D
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight text-slate-100">
              ATELIER <span className="text-[#d4a574]">3D</span>
            </h1>
            <p className="hidden text-[10px] tracking-[0.12em] text-slate-500 sm:block">
              토탈 코디네이션 스튜디오
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              apiMode === 'live'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-slate-700/80 bg-slate-900/90 text-slate-300'
            }`}
          >
            {apiMode === 'live' ? (
              <Wifi className="h-3 w-3" aria-hidden="true" />
            ) : (
              <WifiOff className="h-3 w-3 text-[#d4a574]" aria-hidden="true" />
            )}
            <span>{apiMode === 'live' ? 'API 연결됨' : '로컬 폴백'}</span>
          </span>

          <AuthPanel />
        </div>
      </header>

      {/* 메인 워크스페이스 */}
      <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[1fr_410px] xl:grid-cols-[1fr_440px]">
        {/* 좌측/중앙 3D 뷰포트 */}
        <section
          aria-label="3D 아바타 뷰포트"
          className="relative min-h-[380px] overflow-hidden bg-[radial-gradient(circle_at_50%_35%,_#1b2232_0%,_#0d111a_58%,_#07090e_100%)]"
        >
          <SceneCanvas
            avatar={avatar}
            outfit={outfit}
            catalog={catalog}
            cameraPreset={cameraPreset}
            baseAvatarUrl={BASE_AVATAR_URL}
            photoTextures={photoTextures}
            livingMotionEnabled={livingMotionEnabled}
            customAvatarGlbUrl={customAvatarGlbUrl}
            onLoadingChange={setSceneLoading}
            onError={setSceneError}
          />

          {/* 상단 체형 요약 칩 */}
          <div className="pointer-events-none absolute left-4 top-4 flex flex-wrap gap-1.5">
            <span className="rounded-full border border-white/10 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-md">
              신장 <strong className="font-mono text-[#e7c39a]">{avatar.measurementsCm.height}</strong>cm
            </span>
            <span className="rounded-full border border-white/10 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-md">
              가슴 <strong className="font-mono text-[#e7c39a]">{avatar.measurementsCm.chest}</strong>
            </span>
            <span className="rounded-full border border-white/10 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-md">
              허리 <strong className="font-mono text-[#e7c39a]">{avatar.measurementsCm.waist}</strong>
            </span>
            <span className="hidden rounded-full border border-white/10 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-md sm:inline-flex">
              골반 <strong className="ml-1 font-mono text-[#e7c39a]">{avatar.measurementsCm.hip}</strong>
            </span>
            <span className="hidden rounded-full border border-white/10 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-200 backdrop-blur-md md:inline-flex">
              어깨{' '}
              <strong className="ml-1 font-mono text-[#e7c39a]">
                {avatar.measurementsCm.shoulderWidth}
              </strong>
            </span>
          </div>

          {/* 로딩 인디케이터 */}
          {isSceneLoading ? (
            <div className="pointer-events-none absolute right-4 top-4 flex items-center gap-2 rounded-full border border-[#d4a574]/35 bg-slate-950/80 px-3 py-1.5 text-xs text-[#f0d0aa] backdrop-blur-md">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              3D 에셋 불러오는 중...
            </div>
          ) : null}

          {/* 3D 씬 에러 배너 */}
          {sceneError ? (
            <div
              role="alert"
              className="absolute left-4 right-4 top-14 flex items-start justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/85 px-3.5 py-2.5 text-xs text-rose-100 shadow-xl backdrop-blur-md lg:right-auto lg:max-w-md"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" aria-hidden="true" />
                <span>{sceneError}</span>
              </div>
              <button
                type="button"
                aria-label="에러 배너 닫기"
                onClick={() => setSceneError(null)}
                className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {/* 하단 현재 코디 요약 */}
          <div className="pointer-events-none absolute bottom-4 left-4 hidden rounded-xl border border-white/10 bg-slate-950/75 px-3 py-2 backdrop-blur-md sm:block">
            <p className="text-xs font-medium text-slate-100">{outfit.outfitName}</p>
            <p className="text-[10px] text-slate-400">
              장착 파츠 {equippedCount}개 · 피부 톤 {avatar.skinToneHex}
            </p>
          </div>

          {/* 하단 플로팅 카메라 프리셋 + 생동감 모션 토글 */}
          <div
            role="group"
            aria-label="카메라 프리셋"
            className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border border-white/10 bg-slate-950/80 p-1 shadow-2xl shadow-black/50 backdrop-blur-md"
          >
            {CAMERA_PRESETS.map((preset) => {
              const isActive = cameraPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setCameraPreset(preset.id)}
                  className={`rounded-full px-4 py-1.5 text-xs font-medium transition ${
                    isActive
                      ? 'bg-[#d4a574] text-slate-950 shadow'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
            <span className="mx-0.5 h-4 w-px bg-white/15" aria-hidden="true" />
            <button
              type="button"
              aria-pressed={livingMotionEnabled}
              aria-label="생동감 모션 토글"
              onClick={() => setLivingMotionEnabled(!livingMotionEnabled)}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition ${
                livingMotionEnabled
                  ? 'bg-emerald-400/20 text-emerald-200 ring-1 ring-emerald-400/40'
                  : 'text-slate-400 hover:bg-white/10 hover:text-slate-200'
              }`}
            >
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{livingMotionEnabled ? '생동감 ON' : '생동감 OFF'}</span>
            </button>
          </div>
        </section>

        {/* 우측 컨트롤 패널 */}
        <aside className="flex min-h-0 flex-col border-t border-slate-800/80 bg-[#0d1118]/95 lg:border-l lg:border-t-0">
          <nav
            aria-label="작업 패널"
            className="grid shrink-0 grid-cols-3 border-b border-slate-800/80 bg-[#0b0e15]/80 px-2 pt-2"
          >
            {SIDEBAR_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeSidebarTab === tab.id;
              const showLock = Boolean(tab.protected && isConfigured && !isAuthenticated);
              return (
                <button
                  key={tab.id}
                  type="button"
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => handleSelectTab(tab.id)}
                  className={`flex items-center justify-center gap-1.5 border-b-2 px-2 py-2.5 text-xs font-medium transition ${
                    isActive
                      ? 'border-[#d4a574] text-[#f2d2ab]'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                  {showLock ? (
                    <Lock className="h-3 w-3 text-[#d4a574]/80" aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </nav>

          {lastValidationError ? (
            <div
              role="alert"
              className="mx-4 mt-3 flex items-start justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
            >
              <span>{lastValidationError}</span>
              <button
                type="button"
                aria-label="알림 닫기"
                onClick={clearValidationError}
                className="text-amber-300 hover:text-amber-100"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {activeSidebarTab === 'wardrobe' ? <WardrobePanel /> : null}
            {activeSidebarTab === 'avatar' ? (
              <ProtectedRoute
                featureLabel="3D 아바타 복원"
                description="로그인 후 개인 체형 복원 Job과 클라우드 프로필을 이용할 수 있습니다."
                targetTab="avatar"
              >
                <AvatarSetupPanel />
              </ProtectedRoute>
            ) : null}
            {activeSidebarTab === 'outfits' ? (
              <ProtectedRoute
                featureLabel="저장된 코디"
                description="로그인 후 나만의 3D 코디를 클라우드에 저장하고 불러올 수 있습니다."
                targetTab="outfits"
              >
                <OutfitsPanel />
              </ProtectedRoute>
            ) : null}
          </div>
        </aside>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AtelierWorkspace />
    </AuthProvider>
  );
}
