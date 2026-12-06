import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { createInstance } from 'i18next';
import type { TFunction } from 'i18next';
import { normalizeAuthFilesResponse } from '@/services/api/authFiles';
import { isAntigravityWorkforceAuthFile } from '@/features/authFiles/constants';
import {
  createAuthFileRefreshPending,
  refreshAuthFile,
  type AuthFileRefreshDeps,
} from '@/features/authFiles/refreshActions';
import { WorkforceReauthDialog } from '@/features/authFiles/components/WorkforceReauthDialog';
import type { AuthFileItem } from '@/types';
import en from '@/i18n/locales/en.json';
import zhCN from '@/i18n/locales/zh-CN.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import ru from '@/i18n/locales/ru.json';
import vi from '@/i18n/locales/vi.json';
import ko from '@/i18n/locales/ko.json';
import tr from '@/i18n/locales/tr.json';

const WORKFORCE_PROVIDER = 'locations/global/workforcePools/corp-pool/providers/okta';

const renderEn = async (element: ReturnType<typeof createElement>) => {
  const i18n = createInstance();
  await i18n.init({ lng: 'en', resources: { en: { translation: en } } });
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, element));
};

const baseFile = (overrides: Partial<AuthFileItem> = {}): AuthFileItem => ({
  name: 'antigravity-workforce-proj-us-deadbeef.json',
  type: 'antigravity',
  provider: 'antigravity',
  projectId: 'proj',
  authMethod: 'workforce',
  workforceProvider: WORKFORCE_PROVIDER,
  antigravityQuotaMode: 'enterprise',
  ...overrides,
});

describe('Antigravity Workforce credential detection and normalization', () => {
  test('normalizes auth_method and workforce_provider from /credentials', () => {
    const normalized = normalizeAuthFilesResponse({
      files: [
        {
          name: 'custom-wif.json',
          type: 'antigravity',
          project_id: 'proj-a',
          auth_method: 'workforce',
          workforce_provider: WORKFORCE_PROVIDER,
          antigravity_quota_mode: 'enterprise',
        },
      ],
    });
    expect(normalized.files[0]?.authMethod).toBe('workforce');
    expect(normalized.files[0]?.workforceProvider).toBe(WORKFORCE_PROVIDER);
    expect(isAntigravityWorkforceAuthFile(normalized.files[0]!)).toBe(true);
  });

  test('identifies WIF credentials including legacy filename fallback, while excluding personal and runtime-only', () => {
    expect(isAntigravityWorkforceAuthFile(baseFile())).toBe(true);
    expect(
      isAntigravityWorkforceAuthFile(
        baseFile({ authMethod: undefined, workforceProvider: undefined })
      )
    ).toBe(true);
    expect(
      isAntigravityWorkforceAuthFile({
        name: 'antigravity-user@example.com.json',
        type: 'antigravity',
        antigravityQuotaMode: 'enterprise',
      })
    ).toBe(false);
    expect(
      isAntigravityWorkforceAuthFile(baseFile({ runtimeOnly: true }))
    ).toBe(false);
    expect(
      isAntigravityWorkforceAuthFile({ name: 'codex-user.json', type: 'codex' })
    ).toBe(false);
  });
});

describe('Workforce re-sign-in UI and refresh fallback', () => {
  test('AuthFileCard gates the Workforce Re-sign in button on isAntigravityWorkforceAuthFile', () => {
    const source = readFileSync('src/features/authFiles/components/AuthFileCard.tsx', 'utf8');
    expect(source).toContain('isAntigravityWorkforceAuthFile(file)');
    expect(source).toContain("t('auth_files.workforce_reauth_button')");
    expect(source).toContain('onWorkforceReauth(file)');
  });

  test('WorkforceReauthDialog auto-starts when provider and project are saved, or prompts once for legacy WIF files', async () => {
    const savedMarkup = await renderEn(
      createElement(WorkforceReauthDialog, {
        open: true,
        file: baseFile(),
        onClose: () => {},
      })
    );
    expect(savedMarkup).toContain(en.auth_files.workforce_reauth_title);
    expect(savedMarkup).toContain(en.auth_login.generating_link);
    expect(savedMarkup).toContain(en.auth_login.workforce_open_hint);
    expect(savedMarkup).toContain(en.auth_login.workforce_callback_hint);
    expect(savedMarkup).not.toContain(en.auth_files.workforce_reauth_legacy_hint);

    const legacyMarkup = await renderEn(
      createElement(WorkforceReauthDialog, {
        open: true,
        file: baseFile({ workforceProvider: undefined }),
        onClose: () => {},
      })
    );
    expect(legacyMarkup).toContain(en.auth_files.workforce_reauth_legacy_hint);
    expect(legacyMarkup).toContain(en.auth_login.workforce_provider);
    expect(legacyMarkup).toContain(en.auth_login.workforce_project);
    expect(legacyMarkup).toContain('value="proj"');
  });

  test('manual refresh opens Workforce re-sign-in when Google STS reports an expired session', async () => {
    const expiredTargets: AuthFileItem[] = [];
    const notifications: Array<{ message: string; type: string }> = [];
    const deps: AuthFileRefreshDeps = {
      requestManualRefresh: async () => {
        throw new Error(
          'workforce session expired or rejected by Google STS; sign in again or reimport workforce ADC'
        );
      },
      requestAllManualRefresh: async () => [],
      getConnectionRevision: () => 1,
      setManualRefreshing: () => {},
      setRefreshingAllCredentials: () => {},
      setRefreshResults: () => {},
      showConfirmation: () => {},
      showNotification: (message, type) => notifications.push({ message, type }),
      invalidateInFlightLoads: () => {},
      notifyAuthFilesChanged: () => {},
      onFilesMutated: () => {},
      reloadFiles: async () => {},
      onWorkforceSessionExpired: (item) => expiredTargets.push(item),
      t: ((key: string, opts?: Record<string, string>) =>
        opts?.message ? `${key}:${opts.message}` : key) as unknown as TFunction,
    };

    const file = baseFile();
    await refreshAuthFile(deps, createAuthFileRefreshPending(), file);

    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.type).toBe('error');
    expect(expiredTargets).toEqual([file]);
  });

  test('all locales translate the new Workforce re-sign-in keys', () => {
    const locales = { en, 'zh-CN': zhCN, 'zh-TW': zhTW, ru, vi, ko, tr } as const;
    const keys = [
      'workforce_reauth_button',
      'workforce_reauth_title',
      'workforce_reauth_target',
      'workforce_reauth_legacy_hint',
      'workforce_reauth_success',
      'workforce_reauth_success_hint',
    ] as const;

    for (const [lng, bundle] of Object.entries(locales)) {
      const section = bundle.auth_files as Record<string, string>;
      for (const key of keys) {
        expect(section[key], `${lng}.auth_files.${key}`).toBeTruthy();
        if (lng !== 'en') {
          expect(section[key], `${lng}.auth_files.${key}`).not.toBe(en.auth_files[key]);
        }
      }
    }
  });
});
