import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';
import { useCoordinatorStore, type SidebarTab } from '../../store/useCoordinatorStore';

export type AuthModalMode = 'signin' | 'signup' | 'reset';

export interface AuthActionResult {
  ok: boolean;
  message?: string;
  needsEmailConfirmation?: boolean;
}

export interface AuthContextValue {
  isConfigured: boolean;
  isAuthLoading: boolean;
  isAuthenticated: boolean;
  userEmail: string | null;
  isModalOpen: boolean;
  authMode: AuthModalMode;
  redirectTab: SidebarTab | null;
  openAuthModal: (mode?: AuthModalMode, redirectTab?: SidebarTab | null) => void;
  closeAuthModal: () => void;
  setAuthMode: (mode: AuthModalMode) => void;
  signIn: (email: string, password: string) => Promise<AuthActionResult>;
  signUp: (email: string, password: string) => Promise<AuthActionResult>;
  requestPasswordReset: (email: string) => Promise<AuthActionResult>;
  resendConfirmationEmail: (email: string) => Promise<AuthActionResult>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const PROTECTED_TABS: readonly SidebarTab[] = ['avatar', 'outfits'];

function isProtectedTab(tab: SidebarTab): boolean {
  return PROTECTED_TABS.includes(tab);
}

export function formatAuthErrorMessage(message: string): string {
  const lower = message.trim().toLowerCase();
  if (lower.includes('invalid login credentials')) {
    return '가입되지 않은 이메일이거나 비밀번호가 일치하지 않습니다. 처음 이용하신다면 [회원가입] 탭에서 계정을 먼저 만들어 주세요.';
  }
  if (lower.includes('email not confirmed')) {
    return '이메일 인증이 아직 완료되지 않았습니다. 받은 편지함의 인증 링크를 확인하거나 아래에서 인증 메일을 다시 받아 주세요.';
  }
  if (lower.includes('user already registered')) {
    return '이미 가입된 이메일입니다. [로그인] 탭에서 로그인해 주세요.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return '인증 요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.';
  }
  if (lower.includes('password should be at least')) {
    return '비밀번호는 6자 이상 입력해 주세요.';
  }
  return message;
}

export function getCallbackRedirectUrl(): string {
  if (typeof window === 'undefined') {
    return '/auth/callback';
  }
  return `${window.location.origin}/auth/callback`;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const isGuest = useCoordinatorStore((state) => state.isGuest);
  const userEmail = useCoordinatorStore((state) => state.userEmail);
  const setAuthSession = useCoordinatorStore((state) => state.setAuthSession);
  const setActiveSidebarTab = useCoordinatorStore((state) => state.setActiveSidebarTab);
  const syncOutfits = useCoordinatorStore((state) => state.syncOutfits);

  const [isAuthLoading, setIsAuthLoading] = useState<boolean>(isSupabaseConfigured);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<AuthModalMode>('signin');
  const [redirectTab, setRedirectTab] = useState<SidebarTab | null>(null);

  const isAuthenticated = !isGuest && Boolean(userEmail);

  const applySignedOutState = useCallback(() => {
    setAuthSession({ userEmail: null, accessToken: null, isGuest: true });
    const currentTab = useCoordinatorStore.getState().activeSidebarTab;
    if (isSupabaseConfigured && isProtectedTab(currentTab)) {
      setActiveSidebarTab('wardrobe');
      if (typeof window !== 'undefined' && window.location.pathname !== '/') {
        window.history.replaceState({}, '', '/');
      }
    }
  }, [setActiveSidebarTab, setAuthSession]);

  useEffect(() => {
    const client = supabase;
    if (!client) {
      setIsAuthLoading(false);
      return;
    }

    let isMounted = true;

    const bootstrapAuth = async () => {
      try {
        if (typeof window !== 'undefined') {
          const params = new URLSearchParams(window.location.search);
          const code = params.get('code');
          if (code && window.location.pathname === '/auth/callback') {
            await client.auth.exchangeCodeForSession(code);
            window.history.replaceState({}, '', '/');
          }
        }

        const { data: sessionData } = await client.auth.getSession();
        if (!isMounted) {
          return;
        }

        const session = sessionData.session;
        if (!session) {
          applySignedOutState();
          return;
        }

        // 서버 측 getUser() 검증으로 만료/삭제된 세션 토큰을 차단한다.
        const { data: userData, error: userError } = await client.auth.getUser();
        if (!isMounted) {
          return;
        }

        if (userError || !userData.user?.email) {
          await client.auth.signOut();
          applySignedOutState();
          return;
        }

        setAuthSession({
          userEmail: userData.user.email,
          accessToken: session.access_token,
          isGuest: false,
        });
        void syncOutfits();
      } catch {
        if (isMounted) {
          applySignedOutState();
        }
      } finally {
        if (isMounted) {
          setIsAuthLoading(false);
        }
      }
    };

    void bootstrapAuth();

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
        if (event === 'PASSWORD_RECOVERY') {
          setAuthMode('signin');
          setIsModalOpen(true);
        }
      } else {
        applySignedOutState();
        if (event === 'SIGNED_OUT') {
          void syncOutfits();
        }
      }
    });

    return () => {
      isMounted = false;
      listener.subscription.unsubscribe();
    };
  }, [applySignedOutState, setAuthSession, syncOutfits]);

  const openAuthModal = useCallback(
    (mode: AuthModalMode = 'signin', nextTab: SidebarTab | null = null) => {
      setAuthMode(mode);
      setRedirectTab(nextTab);
      setIsModalOpen(true);
    },
    [],
  );

  const closeAuthModal = useCallback(() => {
    setIsModalOpen(false);
    setRedirectTab(null);
  }, []);

  const signIn = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      if (!supabase) {
        return {
          ok: false,
          message: 'Supabase 환경변수가 설정되지 않아 게스트 프로토타입 모드로 동작합니다.',
        };
      }
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        const isEmailUnconfirmed = error.message.toLowerCase().includes('email not confirmed');
        return {
          ok: false,
          message: formatAuthErrorMessage(error.message),
          needsEmailConfirmation: isEmailUnconfirmed,
        };
      }
      setAuthSession({
        userEmail: data.user?.email ?? email,
        accessToken: data.session?.access_token ?? null,
        isGuest: false,
      });
      if (redirectTab) {
        setActiveSidebarTab(redirectTab);
      }
      void syncOutfits();
      setIsModalOpen(false);
      setRedirectTab(null);
      return { ok: true };
    },
    [redirectTab, setActiveSidebarTab, setAuthSession, syncOutfits],
  );

  const signUp = useCallback(
    async (email: string, password: string): Promise<AuthActionResult> => {
      if (!supabase) {
        return {
          ok: false,
          message: 'Supabase 환경변수가 설정되지 않아 게스트 프로토타입 모드로 동작합니다.',
        };
      }
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: getCallbackRedirectUrl(),
        },
      });
      if (error) {
        return { ok: false, message: formatAuthErrorMessage(error.message) };
      }
      if (data.session) {
        setAuthSession({
          userEmail: data.user?.email ?? email,
          accessToken: data.session.access_token,
          isGuest: false,
        });
        if (redirectTab) {
          setActiveSidebarTab(redirectTab);
        }
        void syncOutfits();
        setIsModalOpen(false);
        setRedirectTab(null);
        return { ok: true, needsEmailConfirmation: false };
      }
      return {
        ok: true,
        needsEmailConfirmation: true,
        message: '회원가입이 완료되었습니다. 이메일 인증 링크를 확인한 뒤 로그인해 주세요.',
      };
    },
    [redirectTab, setActiveSidebarTab, setAuthSession, syncOutfits],
  );

  const requestPasswordReset = useCallback(async (email: string): Promise<AuthActionResult> => {
    if (!supabase) {
      return {
        ok: false,
        message: 'Supabase 환경변수가 설정되지 않아 게스트 프로토타입 모드로 동작합니다.',
      };
    }
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: getCallbackRedirectUrl(),
    });
    if (error) {
      return { ok: false, message: formatAuthErrorMessage(error.message) };
    }
    return {
      ok: true,
      message: '비밀번호 재설정 링크를 이메일로 전송했습니다. 받은 편지함을 확인해 주세요.',
    };
  }, []);

  const resendConfirmationEmail = useCallback(async (email: string): Promise<AuthActionResult> => {
    if (!supabase) {
      return {
        ok: false,
        message: 'Supabase 환경변수가 설정되지 않아 게스트 프로토타입 모드로 동작합니다.',
      };
    }
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: getCallbackRedirectUrl(),
      },
    });
    if (error) {
      return { ok: false, message: formatAuthErrorMessage(error.message) };
    }
    return {
      ok: true,
      message: '인증 메일을 다시 전송했습니다. 받은 편지함(스팸함 포함)을 확인해 주세요.',
    };
  }, []);

  const signOut = useCallback(async () => {
    if (supabase) {
      await supabase.auth.signOut();
    }
    applySignedOutState();
    void syncOutfits();
  }, [applySignedOutState, syncOutfits]);

  const value = useMemo<AuthContextValue>(
    () => ({
      isConfigured: isSupabaseConfigured,
      isAuthLoading,
      isAuthenticated,
      userEmail,
      isModalOpen,
      authMode,
      redirectTab,
      openAuthModal,
      closeAuthModal,
      setAuthMode,
      signIn,
      signUp,
      requestPasswordReset,
      resendConfirmationEmail,
      signOut,
    }),
    [
      isAuthLoading,
      isAuthenticated,
      userEmail,
      isModalOpen,
      authMode,
      redirectTab,
      openAuthModal,
      closeAuthModal,
      signIn,
      signUp,
      requestPasswordReset,
      resendConfirmationEmail,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
