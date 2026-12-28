import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider, formatAuthErrorMessage } from '../auth/AuthContext';
import { AuthPanel } from '../auth/AuthPanel';
import { ProtectedRoute } from '../auth/ProtectedRoute';
import { useCoordinatorStore } from '../../store/useCoordinatorStore';

describe('ProtectedRoute', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    useCoordinatorStore.setState({
      isGuest: true,
      userEmail: null,
      accessToken: null,
      activeSidebarTab: 'outfits',
    });
  });

  it('renders protected children in guest prototype mode when Supabase is unconfigured', () => {
    render(
      <AuthProvider>
        <ProtectedRoute
          featureLabel="저장된 코디"
          description="로그인 후 이용 가능합니다."
          targetTab="outfits"
        >
          <div>보호된 콘텐츠</div>
        </ProtectedRoute>
      </AuthProvider>,
    );

    expect(screen.getByText('보호된 콘텐츠')).toBeInTheDocument();
  });

  it('blocks unauthenticated access and opens auth modal when enforced', async () => {
    const user = userEvent.setup();
    render(
      <AuthProvider>
        <AuthPanel />
        <ProtectedRoute
          featureLabel="저장된 코디"
          description="로그인 후 나만의 3D 코디를 클라우드에 저장할 수 있습니다."
          targetTab="outfits"
          forceEnforce
        >
          <div>비밀 코디 데이터</div>
        </ProtectedRoute>
      </AuthProvider>,
    );

    expect(screen.queryByText('비밀 코디 데이터')).not.toBeInTheDocument();
    expect(screen.getByText('저장된 코디 — 로그인 필요')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '이메일로 로그인' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '아틀리에 로그인' })).toBeInTheDocument();
  });

  it('renders protected content when authenticated', () => {
    useCoordinatorStore.setState({
      isGuest: false,
      userEmail: 'stylist@example.com',
      accessToken: 'jwt-token',
    });

    render(
      <AuthProvider>
        <ProtectedRoute
          featureLabel="3D 아바타 복원"
          description="로그인 후 이용 가능합니다."
          targetTab="avatar"
          forceEnforce
        >
          <div>아바타 복원 스튜디오</div>
        </ProtectedRoute>
      </AuthProvider>,
    );

    expect(screen.getByText('아바타 복원 스튜디오')).toBeInTheDocument();
  });

  it('renders auth modal inside document.body via portal when triggered from a blurred header', async () => {
    const user = userEvent.setup();
    render(
      <AuthProvider>
        <header className="h-14 backdrop-blur-md">
          <AuthPanel />
        </header>
      </AuthProvider>,
    );

    const header = document.querySelector('header');
    expect(header).not.toBeNull();

    await user.click(screen.getByRole('button', { name: '로그인' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.parentElement).toBe(document.body);
    expect(header?.contains(dialog)).toBe(false);
  });

  it('translates common Supabase auth errors into Korean guidance messages', () => {
    expect(formatAuthErrorMessage('Invalid login credentials')).toContain('회원가입');
    expect(formatAuthErrorMessage('Email not confirmed')).toContain('이메일 인증');
    expect(formatAuthErrorMessage('User already registered')).toContain('이미 가입된 이메일');
    expect(formatAuthErrorMessage('Email rate limit exceeded')).toContain('요청이 너무 많습니다');
    expect(formatAuthErrorMessage('Password should be at least 6 characters')).toContain('6자 이상');
  });
});
