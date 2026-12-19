'use client';

import { useState } from 'react';
import Link from 'next/link';
import Header from '../components/Header';

export default function LoginPage() {
  const [formData, setFormData] = useState({
    email: '',
    password: '',
  });
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // Knopf bis zur Antwort sperren.
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Ein Fehler ist aufgetreten');
      }

      // Full page load, not router.push: the auth cookie is set by the API response, but a
      // client-side navigation reuses the already-rendered root layout, which read "no cookie"
      // on /login. That layout decides whether the help assistant renders at all.
      const target =
        data.role === 'admin' ? '/admin' : data.role === 'seller' ? '/seller' : '/employee';
      window.location.href = target;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ein Fehler ist aufgetreten');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-100">
      <Header />

      {/* Login Form */}
      <div className="flex items-center justify-center p-4 mt-8">
        <div className="max-w-md w-full bg-white/90 backdrop-blur-sm rounded-lg shadow-lg p-6 md:p-8">
        <h2 className="text-3xl font-bold text-center text-gray-800 mb-6 md:mb-8">Login</h2>
        {error && (
          <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded mb-4 text-lg">
            {error}
          </div>
        )}
        <form onSubmit={handleSubmit}>
          <div className="space-y-5">
            <div>
              <label htmlFor="login-email" className="block text-gray-700 text-lg font-bold mb-2">
                E-Mail oder Benutzername
              </label>
              <input
                id="login-email"
                type="text"
                autoComplete="username"
                className="w-full px-4 py-3 text-lg border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                value={formData.email}
                onChange={(e) =>
                  setFormData({ ...formData, email: e.target.value })
                }
                placeholder="admin oder ihre@email.com"
                required
              />
            </div>
            <div>
              <label htmlFor="login-password" className="block text-gray-700 text-lg font-bold mb-2">
                Passwort
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  className="w-full px-4 py-3 text-lg border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500 pr-12"
                  value={formData.password}
                  onChange={(e) =>
                    setFormData({ ...formData, password: e.target.value })
                  }
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-700 focus:outline-none"
                  aria-label={showPassword ? "Passwort verbergen" : "Passwort anzeigen"}
                >
                  {showPassword ? (
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88" />
                    </svg>
                  ) : (
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
            <div className="text-right">
              <Link
                href="/password-reset"
                className="text-blue-600 hover:text-blue-700 text-sm font-medium"
              >
                Passwort vergessen?
              </Link>
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-yellow-500 text-gray-800 font-bold py-3 px-4 text-lg rounded hover:bg-yellow-600 focus:outline-none focus:ring-2 focus:ring-yellow-500 shadow disabled:opacity-50"
            >
              {submitting ? 'Anmelden…' : 'Anmelden'}
            </button>
          </div>
        </form>
      </div>
      </div>
    </div>
  );
}