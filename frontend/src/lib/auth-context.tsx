'use client';

import React, { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react';
import { authAPI, userAPI } from '@/lib/api';
import { errorMessage } from '@/lib/work';

interface User {
  user_id: number;
  username: string;
  email: string;
  display_name: string;
  is_active: boolean;
  created_at: string;
  avatar_url?: string;
  mfa_enabled?: boolean;
  /** null for a password account, "oidc" for an account created by single sign-on. */
  auth_provider?: string | null;
  /** Organization administrator. Only decides what the UI offers; the API checks it again. */
  is_admin?: boolean;
  /** Administrators, or everyone when the organization allows it. */
  can_create_projects?: boolean;
}

/** A password sign-in either opens a session or asks for a second factor. */
export type LoginOutcome = { status: 'ok' } | { status: 'mfa'; mfaToken: string } | { status: 'error' };

interface AuthContextType {
  user: User | null;
  /**
   * Truthy while signed in. The real token lives in an httpOnly cookie that
   * scripts cannot read; this marker keeps the existing `if (!token)` checks working.
   */
  token: string | null;
  /** Why the last sign-in or registration failed, ready to show. */
  authError: string | null;
  login: (username: string, password: string) => Promise<LoginOutcome>;
  /** Finish a sign-in that asked for a second factor (authenticator or recovery code). */
  verifyMfa: (mfaToken: string, code: string) => Promise<boolean>;
  /** Re-read the profile, e.g. after turning MFA on or off. */
  refreshProfile: () => Promise<boolean>;
  register: (userData: { username: string; email: string; password: string; display_name: string }) => Promise<boolean>;
  logout: () => Promise<void>;
  logoutEverywhere: () => Promise<void>;
  isLoading: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

/** Drop the token older builds kept in localStorage; the cookie replaces it. */
function forgetLegacyToken() {
  try {
    window.localStorage.removeItem('access_token');
  } catch {
    // Storage unavailable: nothing to clean up.
  }
}

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const loadProfile = useCallback(async (): Promise<boolean> => {
    try {
      const response = await userAPI.getProfile();
      setUser(response.data);
      return true;
    } catch (caught) {
      setUser(null);
      const status = (caught as { response?: { status?: number } })?.response?.status;
      // 401 just means "not signed in". Anything else (API down, CORS) is worth saying.
      if (status !== 401) setAuthError(errorMessage(caught, 'Could not check your session'));
      return false;
    }
  }, []);

  useEffect(() => {
    forgetLegacyToken();
    void loadProfile().finally(() => setIsLoading(false));
  }, [loadProfile]);

  const sessionStarted = async (): Promise<boolean> => {
    const ok = await loadProfile();
    if (!ok) {
      setAuthError(
        'Signed in, but the browser did not keep the session cookie. Open the app on the same host as FRONTEND_URL (for example http://localhost:3000).',
      );
    }
    return ok;
  };

  const login = async (username: string, password: string): Promise<LoginOutcome> => {
    setAuthError(null);
    try {
      const response = await authAPI.login(username, password);
      if (response.data?.mfa_required && response.data.mfa_token) {
        return { status: 'mfa', mfaToken: response.data.mfa_token };
      }
    } catch (caught) {
      setAuthError(errorMessage(caught, 'Sign-in failed'));
      return { status: 'error' };
    }
    return (await sessionStarted()) ? { status: 'ok' } : { status: 'error' };
  };

  const verifyMfa = async (mfaToken: string, code: string): Promise<boolean> => {
    setAuthError(null);
    try {
      await authAPI.verifyMfa(mfaToken, code);
    } catch (caught) {
      setAuthError(errorMessage(caught, 'That code did not work'));
      return false;
    }
    return sessionStarted();
  };

  const register = async (userData: { username: string; email: string; password: string; display_name: string }): Promise<boolean> => {
    setAuthError(null);
    try {
      await authAPI.register(userData);
    } catch (caught) {
      setAuthError(errorMessage(caught, 'Registration failed'));
      return false;
    }
    return (await login(userData.username, userData.password)).status === 'ok';
  };

  const logout = async () => {
    try {
      await authAPI.logout();
    } catch {
      // Even if the API is unreachable, forget the user locally.
    }
    setUser(null);
  };

  const logoutEverywhere = async () => {
    try {
      await authAPI.logoutEverywhere();
    } finally {
      setUser(null);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token: user ? 'session' : null,
        authError,
        login,
        verifyMfa,
        refreshProfile: loadProfile,
        register,
        logout,
        logoutEverywhere,
        isLoading,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
