/**
 * Routes `/api/*` requests to:
 * - Same-origin relative URLs when running in the web preview or Electron wrapper.
 * - The embedded Rust loopback API server (with per-session token) when running inside Tauri WebView2.
 */

declare global {
  interface Window {
    __LEAGUTILITY_API_BASE__?: string;
    __LEAGUTILITY_API_TOKEN__?: string;
  }
}

export function apiUrl(path: string): string {
  const base =
    typeof window !== 'undefined' && typeof window.__LEAGUTILITY_API_BASE__ === 'string'
      ? window.__LEAGUTILITY_API_BASE__.replace(/\/+$/, '')
      : '';
  return `${base}${path}`;
}

export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const token =
    typeof window !== 'undefined' && typeof window.__LEAGUTILITY_API_TOKEN__ === 'string'
      ? window.__LEAGUTILITY_API_TOKEN__
      : '';

  if (!token) {
    return fetch(apiUrl(path), init);
  }

  const headers = new Headers(init?.headers);
  headers.set('X-Leagutility-Token', token);

  return fetch(apiUrl(path), {
    ...init,
    headers,
  });
}

export function getStreamUrl(path: string): string {
  const baseUrl = apiUrl(path);
  const token =
    typeof window !== 'undefined' && typeof window.__LEAGUTILITY_API_TOKEN__ === 'string'
      ? window.__LEAGUTILITY_API_TOKEN__
      : '';
  if (!token) return baseUrl;
  const sep = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${sep}token=${encodeURIComponent(token)}`;
}

