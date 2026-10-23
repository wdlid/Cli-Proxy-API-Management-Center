import { DEFAULT_API_PORT, MANAGEMENT_API_PREFIX } from './constants';

export const normalizeApiBase = (input: string): string => {
  let base = (input || '').trim();
  if (!base) return '';
  base = base.replace(/\/+$/i, '');
  base = base.replace(/\/v8\/management$/i, '');
  if (!/^https?:\/\//i.test(base)) {
    base = `http://${base}`;
  }
  return base;
};

export const computeApiUrl = (base: string): string => {
  const normalized = normalizeApiBase(base);
  if (!normalized) return '';
  return `${normalized}${MANAGEMENT_API_PREFIX}`;
};

/**
 * Derive the backend sub-path the management page is served under, e.g.
 * `/cpa001/management.html` -> `/cpa001`, `/management.html` -> ''.
 * The backend hosts the page at `<base>/management.html`, so drop the file segment.
 */
export const resolveBasePathFromPathname = (pathname: string): string => {
  const path = (pathname || '').split(/[?#]/)[0];
  const lastSlash = path.lastIndexOf('/');
  if (lastSlash < 0) return '';
  const dir = path.slice(0, lastSlash).replace(/\/+$/, '');
  return dir.replace(/\/v8\/management$/i, '');
};

export const detectApiBaseFromLocation = (): string => {
  try {
    const { protocol, hostname, port, pathname } = window.location;
    const normalizedPort = port ? `:${port}` : '';
    return normalizeApiBase(
      `${protocol}//${hostname}${normalizedPort}${resolveBasePathFromPathname(pathname)}`
    );
  } catch (error) {
    console.warn('Failed to detect api base from location, fallback to default', error);
    return normalizeApiBase(`http://localhost:${DEFAULT_API_PORT}`);
  }
};
