import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { getFriendlyErrorMessage } from '../hooks/useSupabaseQuery';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState(null);

  const loadProfile = useCallback(async (user) => {
    if (!user || !supabase) {
      setProfile(null);
      return;
    }
    const { data, error } = await supabase
      .from('user_profiles')
      .select('id, email, full_name, role, is_active')
      .eq('id', user.id)
      .maybeSingle();

    if (error || !data || !data.is_active) {
      setProfile(null);
      setSession(null);
      if (error && import.meta.env.DEV) console.error('[QC Hub Auth Profile Error]', error);
      setAuthError(
        "Your account isn't active yet. Please ask your QC Admin to grant you access."
      );
      try {
        await supabase.auth.signOut();
      } catch {
        // Ignore sign-out errors if session is already invalid
      }
      return;
    }
    setAuthError(null);
    setProfile(data);
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setLoading(false);
      return;
    }

    let active = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      const sess = data?.session || null;
      setSession(sess);
      if (sess?.user) {
        await loadProfile(sess.user);
      }
      if (active) setLoading(false);
    });

    const { data: listener } = supabase.auth.onAuthStateChange(async (_event, nextSession) => {
      if (!active) return;
      setSession(nextSession || null);
      if (nextSession?.user) {
        await loadProfile(nextSession.user);
      } else {
        setProfile(null);
      }
      setLoading(false);
    });

    return () => {
      active = false;
      listener?.subscription?.unsubscribe();
    };
  }, [loadProfile]);

  const signIn = useCallback(async (email, password) => {
    if (!supabase) {
      throw new Error("We can't connect to the login system right now. Please contact your admin.");
    }
    setAuthError(null);
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      throw new Error(getFriendlyErrorMessage(error, 'Incorrect email or password.'));
    }
    return data;
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    await supabase.auth.signOut();
    setSession(null);
    setProfile(null);
  }, []);

  const changePassword = useCallback(async (newPassword) => {
    if (!supabase) {
      throw new Error("We can't connect to the login system right now. Please contact your admin.");
    }
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      throw new Error(
        getFriendlyErrorMessage(error, "Couldn't update your password. Please try again.")
      );
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        profile,
        role: profile?.role || null,
        loading,
        authError,
        isConfigured: isSupabaseConfigured,
        signIn,
        signOut,
        changePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
