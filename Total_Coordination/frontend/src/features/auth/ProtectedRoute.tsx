import { type ReactNode } from 'react';
import { Loader2, Lock, LogIn, UserPlus } from 'lucide-react';
import type { SidebarTab } from '../../store/useCoordinatorStore';
import { useAuth } from './AuthContext';

export interface ProtectedRouteProps {
  children: ReactNode;
  featureLabel: string;
  description: string;
  targetTab: SidebarTab;
  forceEnforce?: boolean;
}

export function ProtectedRoute({
  children,
  featureLabel,
  description,
  targetTab,
  forceEnforce = false,
}: ProtectedRouteProps) {
  const { isConfigured, isAuthLoading, isAuthenticated, openAuthModal } = useAuth();

  // Supabase 미설정(로컬 게스트 체험) 환경에서는 기본 게스트 모드를 유지한다.
  if (!isConfigured && !forceEnforce) {
    return <>{children}</>;
  }

  if (isAuthLoading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex flex-col items-center justify-center rounded-2xl border border-slate-800/80 bg-slate-900/50 px-6 py-12 text-center"
      >
        <Loader2 className="h-6 w-6 animate-spin text-[#d4a574]" aria-hidden="true" />
        <p className="mt-3 text-xs font-medium text-slate-300">인증 상태를 확인하는 중...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <section
        aria-label={`${featureLabel} 보호 안내`}
        className="rounded-2xl border border-[#d4a574]/30 bg-slate-900/70 p-6 text-center shadow-xl shadow-black/30"
      >
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-[#d4a574]/40 bg-[#d4a574]/15 text-[#f0d0aa]">
          <Lock className="h-5 w-5" aria-hidden="true" />
        </div>
        <h2 className="mt-4 text-base font-semibold text-slate-100">
          {featureLabel} — 로그인 필요
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-slate-400">{description}</p>
        <p className="mt-1 text-[11px] text-slate-500">
          로그인 없이도 좌측 3D 뷰포트와 코디네이션 체험은 계속 이용하실 수 있습니다.
        </p>

        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            onClick={() => openAuthModal('signin', targetTab)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#d4a574] px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-[#e1b78a]"
          >
            <LogIn className="h-4 w-4" aria-hidden="true" />
            이메일로 로그인
          </button>
          <button
            type="button"
            onClick={() => openAuthModal('signup', targetTab)}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-950/70 px-4 py-2 text-xs font-medium text-slate-200 transition hover:border-[#d4a574]/50 hover:text-[#f0d0aa]"
          >
            <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
            계정 만들기
          </button>
        </div>
      </section>
    );
  }

  return <>{children}</>;
}
