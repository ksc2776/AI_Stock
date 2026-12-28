import { useEffect, useState, type FormEvent } from 'react';
import { Cloud, CloudOff, LogIn, LogOut, Sparkles, UserCheck, X } from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';
import { useCoordinatorStore } from '../../store/useCoordinatorStore';

type AuthMode = 'signin' | 'signup';

export function AuthPanel() {
  const isGuest = useCoordinatorStore((state) => state.isGuest);
  const userEmail = useCoordinatorStore((state) => state.userEmail);
  const setAuthSession = useCoordinatorStore((state) => state.setAuthSession);
  const syncOutfits = useCoordinatorStore((state) => state.syncOutfits);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setAuthSession({ userEmail: null, accessToken: null, isGuest: true });
      return;
    }

    let isMounted = true;

    void client.auth.getSession().then(({ data }) => {
      if (!isMounted) {
        return;
      }
      const session = data.session;
      if (session?.user?.email) {
        setAuthSession({
          userEmail: session.user.email,
          accessToken: session.access_token,
          isGuest: false,
        });
        void syncOutfits();
      } else {
        setAuthSession({ userEmail: null, accessToken: null, isGuest: true });
      }
    });

    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
      if (!isMounted) {
        return;
      }
      if (session?.user?.email) {
        setAuthSession({
          userEmail: session.user.email,
          accessToken: session.access_token,
          isGuest: false,
        });
        if (event === 'SIGNED_IN') {
          void syncOutfits();
        }
      } else {
        setAuthSession({ userEmail: null, accessToken: null, isGuest: true });
        if (event === 'SIGNED_OUT') {
          void syncOutfits();
        }
      }
    });

    return () => {
      isMounted = false;
      listener.subscription.unsubscribe();
    };
  }, [setAuthSession, syncOutfits]);

  useEffect(() => {
    if (!isModalOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isModalOpen]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);

    if (!supabase) {
      setFeedback({
        type: 'error',
        text: 'Supabase 환경변수가 설정되지 않아 게스트 프로토타입 모드로 동작합니다.',
      });
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || password.length < 6) {
      setFeedback({
        type: 'error',
        text: '올바른 이메일과 6자 이상의 비밀번호를 입력해 주세요.',
      });
      return;
    }

    setIsSubmitting(true);
    try {
      if (authMode === 'signin') {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: trimmedEmail,
          password,
        });
        if (error) {
          setFeedback({ type: 'error', text: error.message });
          return;
        }
        setAuthSession({
          userEmail: data.user?.email ?? trimmedEmail,
          accessToken: data.session?.access_token ?? null,
          isGuest: false,
        });
        void syncOutfits();
        setPassword('');
        setIsModalOpen(false);
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: trimmedEmail,
          password,
        });
        if (error) {
          setFeedback({ type: 'error', text: error.message });
          return;
        }
        if (data.session) {
          setAuthSession({
            userEmail: data.user?.email ?? trimmedEmail,
            accessToken: data.session.access_token,
            isGuest: false,
          });
          void syncOutfits();
          setPassword('');
          setIsModalOpen(false);
        } else {
          setFeedback({
            type: 'success',
            text: '회원가입이 완료되었습니다. 이메일 인증 후 로그인해 주세요.',
          });
        }
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    if (supabase) {
      await supabase.auth.signOut();
    }
    setAuthSession({ userEmail: null, accessToken: null, isGuest: true });
    void syncOutfits();
  };

  return (
    <>
      <div className="flex items-center gap-2">
        {!isGuest && userEmail ? (
          <>
            <span className="hidden items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300 sm:inline-flex">
              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="max-w-[160px] truncate">{userEmail}</span>
            </span>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-amber-400/50 hover:text-amber-200"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              로그아웃
            </button>
          </>
        ) : (
          <>
            <span
              className="hidden items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-[11px] font-medium text-amber-200 md:inline-flex"
              title={
                isSupabaseConfigured
                  ? '로그인하면 코디가 클라우드에 동기화됩니다.'
                  : '게스트 프로토타입 모드 (로컬 저장)'
              }
            >
              {isSupabaseConfigured ? (
                <Cloud className="h-3 w-3" aria-hidden="true" />
              ) : (
                <CloudOff className="h-3 w-3" aria-hidden="true" />
              )}
              게스트 체험
            </span>
            <button
              type="button"
              onClick={() => {
                setFeedback(null);
                setIsModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d4a574]/50 bg-[#d4a574]/15 px-3 py-1.5 text-xs font-medium text-[#f0d0aa] transition hover:bg-[#d4a574]/25"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              로그인
            </button>
          </>
        )}
      </div>

      {isModalOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-modal-title"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#0f131b] p-6 shadow-2xl shadow-black/60"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="auth-modal-title" className="text-lg font-semibold text-slate-100">
                  {authMode === 'signin' ? '아틀리에 로그인' : '아틀리에 회원가입'}
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  계정 연결 시 나만의 3D 아바타와 코디를 안전하게 저장할 수 있습니다.
                </p>
              </div>
              <button
                type="button"
                aria-label="닫기"
                onClick={() => setIsModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {!isSupabaseConfigured ? (
              <div className="mt-4 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs leading-relaxed text-amber-100">
                <div className="flex items-center gap-1.5 font-medium text-amber-200">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  게스트 프로토타입 모드 안내
                </div>
                <p className="mt-1 text-amber-100/80">
                  현재 Supabase 환경변수(<code className="font-mono">VITE_SUPABASE_URL</code>,{' '}
                  <code className="font-mono">VITE_SUPABASE_ANON_KEY</code>)가 설정되지 않았습니다.
                  로그인 없이도 모든 3D 피팅·메이크업·로컬 코디 저장 기능을 자유롭게 체험할 수 있습니다.
                </p>
              </div>
            ) : null}

            <div className="mt-5 grid grid-cols-2 rounded-xl border border-slate-800 bg-slate-950/70 p-1">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signin');
                  setFeedback(null);
                }}
                className={`rounded-lg py-1.5 text-xs font-medium transition ${
                  authMode === 'signin'
                    ? 'bg-[#d4a574]/20 text-[#f3d4af]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                로그인
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('signup');
                  setFeedback(null);
                }}
                className={`rounded-lg py-1.5 text-xs font-medium transition ${
                  authMode === 'signup'
                    ? 'bg-[#d4a574]/20 text-[#f3d4af]'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                회원가입
              </button>
            </div>

            <form className="mt-4 space-y-3" onSubmit={(event) => void handleSubmit(event)}>
              <div>
                <label htmlFor="auth-email" className="mb-1 block text-xs font-medium text-slate-300">
                  이메일
                </label>
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="name@example.com"
                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-[#d4a574]"
                  required
                />
              </div>
              <div>
                <label
                  htmlFor="auth-password"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  비밀번호
                </label>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={authMode === 'signin' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="6자 이상 입력"
                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-[#d4a574]"
                  required
                />
              </div>

              {feedback ? (
                <p
                  className={`rounded-lg px-3 py-2 text-xs ${
                    feedback.type === 'error'
                      ? 'border border-rose-500/30 bg-rose-500/10 text-rose-200'
                      : 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                  }`}
                >
                  {feedback.text}
                </p>
              ) : null}

              <button
                type="submit"
                disabled={isSubmitting || !isSupabaseConfigured}
                className="w-full rounded-xl bg-[#d4a574] px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-[#e1b78a] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {isSubmitting
                  ? '처리 중...'
                  : authMode === 'signin'
                    ? '이메일로 로그인'
                    : '계정 만들기'}
              </button>
            </form>

            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="mt-3 w-full rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:text-slate-100"
            >
              게스트로 계속 체험하기
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
