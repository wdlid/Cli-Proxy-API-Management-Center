/**
 * OAuth and device-code login API
 */

import { apiClient } from './client';
import {
  isManagementOAuthProviderKey,
  normalizeManagementOAuthProviderKey,
} from '@/utils/providerKeys';

export const ANTIGRAVITY_WORKFORCE_PROVIDER = 'antigravity-workforce';

export type BuiltInOAuthProvider =
  | 'codex'
  | 'anthropic'
  | 'antigravity'
  | typeof ANTIGRAVITY_WORKFORCE_PROVIDER
  | 'kimi'
  | 'kimi-ai'
  | 'xai'
  | 'devin'
  | 'meta'
  | 'copilot';

export interface OAuthStartResponse {
  url: string;
  state?: string;
  user_code?: string;
  flow?: string;
  expires_in?: number;
}

export interface OAuthCallbackResponse {
  status: 'ok';
}

export interface OAuthCancelResponse {
  status: 'ok';
  cancelled: boolean;
}

const WEBUI_SUPPORTED = new Set<string>(['codex', 'claude', 'antigravity', 'xai', 'devin']);

const normalizeProviderForManagementPath = (provider: string): string => {
  const key = normalizeManagementOAuthProviderKey(provider);
  if (!isManagementOAuthProviderKey(key)) {
    throw new Error('Invalid OAuth provider');
  }
  return key === 'anthropic' ? 'claude' : key;
};

export interface OAuthStartOptions {
  /**
   * Session-only proxy for this login and the credential it produces. The backend accepts it
   * only in a POST body; blank values keep the original GET request.
   */
  proxyUrl?: string;
}

export interface WorkforceLoginInput {
  workforceProvider?: string;
  projectId?: string;
  /** Existing Workforce credential filename to renew in place. */
  name?: string;
  authIndex?: string;
}

export interface SiwcBindResponse {
  status: 'ok';
  url: string;
  state: string;
  flow: 'siwc_bind';
  expires_in: number;
}

const buildWorkforceStartBody = (input: WorkforceLoginInput): Record<string, string> => {
  const body: Record<string, string> = {};
  const name = input.name?.trim();
  const authIndex = input.authIndex?.trim();
  const workforceProvider = input.workforceProvider?.trim();
  const projectId = input.projectId?.trim();
  if (name) body.name = name;
  if (name && authIndex) body.auth_index = authIndex;
  if (workforceProvider) body.workforce_provider = workforceProvider;
  if (projectId) body.project_id = projectId;
  return body;
};

export const oauthApi = {
  startWorkforceAuth: (input: WorkforceLoginInput, signal?: AbortSignal) =>
    apiClient.post<OAuthStartResponse>(
      '/oauth/antigravity-workforce/start',
      buildWorkforceStartBody(input),
      signal ? { signal } : undefined
    ),

  submitWorkforceCallback: (state: string, redirectUrl: string, signal?: AbortSignal) =>
    apiClient.post<OAuthCallbackResponse>(
      '/oauth/antigravity-workforce/callback',
      { state, redirect_url: redirectUrl },
      signal ? { signal } : undefined
    ),

  startSiwcBind: (name: string, signal?: AbortSignal) =>
    apiClient.post<SiwcBindResponse>('/oauth/siwc/bind', { name }, signal ? { signal } : undefined),

  startAuth: (provider: string, signal?: AbortSignal, options: OAuthStartOptions = {}) => {
    const providerKey = normalizeProviderForManagementPath(provider);
    const params: Record<string, string | boolean> = { provider: providerKey };
    if (WEBUI_SUPPORTED.has(providerKey)) {
      params.is_webui = true;
    }
    const proxyUrl = options.proxyUrl?.trim();
    if (proxyUrl) {
      // The backend rejects proxy_url in the query string, so everything moves to the body.
      return apiClient.post<OAuthStartResponse>(
        '/oauth/auth-url',
        { ...params, proxy_url: proxyUrl },
        signal ? { signal } : undefined
      );
    }
    return apiClient.get<OAuthStartResponse>('/oauth/auth-url', {
      params,
      ...(signal ? { signal } : {}),
    });
  },

  getAuthStatus: (state: string, signal?: AbortSignal) =>
    apiClient.get<{ status: 'ok' | 'wait' | 'error'; error?: string }>(`/oauth/status`, {
      params: { state },
      ...(signal ? { signal } : {}),
    }),

  cancelSession: (state: string, signal?: AbortSignal) =>
    apiClient.delete<OAuthCancelResponse>('/oauth/session', {
      params: { state },
      ...(signal ? { signal } : {}),
    }),

  submitCallback: (provider: string, redirectUrl: string, signal?: AbortSignal) => {
    const providerKey = normalizeProviderForManagementPath(provider);
    return apiClient.post<OAuthCallbackResponse>(
      '/oauth/callback',
      { provider: providerKey, redirect_url: redirectUrl },
      signal ? { signal } : undefined
    );
  },
};

/** Start and cleanup must use the same connection, even after the dialog closes. */
export function captureSiwcBindingApi() {
  const client = apiClient.captureConnection();
  return {
    start: (name: string) => client.post<SiwcBindResponse>('/oauth/siwc/bind', { name }),
    cancel: (state: string) => client.delete('/oauth/session', { params: { state } }),
  };
}

/** Pin the owning connection for Workforce re-sign-in so cancel/poll never cross connections. */
export function captureWorkforceAuthApi() {
  const client = apiClient.captureConnection();
  return {
    start: (input: WorkforceLoginInput, signal?: AbortSignal) =>
      client.post<OAuthStartResponse>(
        '/oauth/antigravity-workforce/start',
        buildWorkforceStartBody(input),
        signal ? { signal } : undefined
      ),
    submitCallback: (state: string, redirectUrl: string, signal?: AbortSignal) =>
      client.post<OAuthCallbackResponse>(
        '/oauth/antigravity-workforce/callback',
        { state, redirect_url: redirectUrl },
        signal ? { signal } : undefined
      ),
    getStatus: (state: string, signal?: AbortSignal) =>
      client.get<{ status: 'ok' | 'wait' | 'error'; error?: string }>('/oauth/status', {
        params: { state },
        ...(signal ? { signal } : {}),
      }),
    cancel: (state: string) =>
      client.delete<OAuthCancelResponse>('/oauth/session', { params: { state } }),
  };
}
