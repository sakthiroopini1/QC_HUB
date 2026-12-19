import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { getFriendlyErrorMessage } from '../hooks/useSupabaseQuery';

export default function LoginPage() {
  const { session, role, loading, authError, isConfigured, signIn } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!loading && session && role) {
    return <Navigate to={role === 'developer' ? '/bugs' : '/overview'} replace />;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Enter both your email and password to sign in.');
      return;
    }
    setSubmitting(true);
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      const msg = err?.message || '';
      if (msg === "We can't connect to the login system right now. Please contact your admin.") {
        setError(msg);
      } else {
        setError(getFriendlyErrorMessage(err, 'Incorrect email or password.'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen w-full bg-surface flex items-center justify-center px-6 py-12">
      <article className="w-full max-w-[420px] bg-surface-container text-on-surface border border-outline rounded-2xl p-8 shadow-[0_1px_3px_rgba(17,24,39,0.04),0_4px_12px_rgba(17,24,39,0.03)]">
        <header className="mb-8 text-center">
          <div className="inline-flex items-center justify-center gap-2 mb-1">
            <span className="w-2.5 h-2.5 rounded-full bg-primary inline-block" aria-hidden="true" />
            <h1 className="font-headline text-2xl font-bold text-on-surface tracking-tight">QC HUB</h1>
          </div>
          <p className="text-sm text-muted">Quality &amp; Defect Portal</p>
        </header>

        {!isConfigured && (
          <div className="mb-4 rounded-lg bg-warning-tint border border-amber-300 px-3.5 py-2.5 text-xs text-amber-900">
            The sign-in service isn&apos;t set up right now. Please contact your admin.
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
          <label className="flex flex-col gap-1.5 w-full">
            <span className="text-xs font-medium text-on-surface">Email</span>
            <input
              type="email"
              name="email"
              autoComplete="email"
              placeholder="name@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="w-full px-3.5 py-2.5 rounded-lg bg-surface-container text-on-surface placeholder:text-muted border border-outline-strong focus:border-primary-hover focus:ring-2 focus:ring-primary/30 focus:outline-none text-sm"
            />
          </label>

          <label className="flex flex-col gap-1.5 w-full">
            <span className="text-xs font-medium text-on-surface">Password</span>
            <div className="relative flex items-center">
              <input
                type={showPassword ? 'text' : 'password'}
                name="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full pl-3.5 pr-10 py-2.5 rounded-lg bg-surface-container text-on-surface placeholder:text-muted border border-outline-strong focus:border-primary-hover focus:ring-2 focus:ring-primary/30 focus:outline-none text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 inline-flex items-center justify-center w-7 h-7 rounded text-muted hover:text-on-surface cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </label>

          <button
            type="submit"
            disabled={submitting || !isConfigured}
            className="w-full inline-flex items-center justify-center px-6 py-2.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary font-semibold text-sm transition-colors disabled:opacity-60 cursor-pointer"
          >
            {submitting ? 'Signing in…' : 'Sign In'}
          </button>

          {(error || authError) && (
            <p
              role="status"
              className="text-xs text-center text-error bg-error-tint border border-error/20 rounded-lg px-3 py-2"
            >
              {error || authError}
            </p>
          )}
        </form>

        <footer className="mt-6 pt-4 border-t border-outline">
          <p className="text-xs text-muted text-center">
            Access is scoped by role (Admin, QC Engineer, Management, or Developer).
          </p>
        </footer>
      </article>
    </main>
  );
}
