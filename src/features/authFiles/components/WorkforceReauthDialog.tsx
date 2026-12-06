import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { IconLoader2 } from '@/components/ui/icons';
import iconAntigravity from '@/assets/icons/antigravity.svg';
import { captureWorkforceAuthApi, type WorkforceLoginInput } from '@/services/api';
import { useAuthStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { getErrorMessage } from '@/utils/helpers';
import { notifyAuthFilesChanged } from '@/features/authFiles/authFilesEvents';
import { deriveAuthFileIdentity, stripJsonExtension } from '@/features/authFiles/identity';
import { createOAuthAttempts, type OAuthAttempt } from '@/features/oauth/oauthAttempts';
import { splitAuthUrl } from '@/features/oauth/flowView';
import { CopyButton } from '@/features/oauth/components/CopyButton';
import { DialogTitle } from '@/features/oauth/components/OAuthFlowDialog';
import dialogStyles from '@/features/oauth/components/OAuthFlowDialog.module.scss';
import siwcStyles from '@/features/oauth/components/SiwcBindDialog.module.scss';

const POLL_INTERVAL_MS = 3000;

type Phase = 'form' | 'starting' | 'waiting' | 'success' | 'error';

export interface WorkforceReauthDialogProps {
  open: boolean;
  file: AuthFileItem;
  onClose: () => void;
  onSuccess?: (file: AuthFileItem) => void;
}

const readSavedWorkforceProvider = (file: AuthFileItem): string => {
  const direct = typeof file.workforceProvider === 'string' ? file.workforceProvider.trim() : '';
  if (direct) return direct;
  const raw = file['workforce_provider'];
  return typeof raw === 'string' ? raw.trim() : '';
};

const readSavedProjectId = (file: AuthFileItem): string => {
  const direct = typeof file.projectId === 'string' ? file.projectId.trim() : '';
  if (direct) return direct;
  const raw = file['project_id'];
  return typeof raw === 'string' ? raw.trim() : '';
};

/**
 * Re-authenticates an existing Antigravity Workforce (WIF) credential in place.
 * When the credential already stores its workforce_provider and project_id, link generation
 * starts immediately; older WIF files prompt once for the provider ID (with project prefilled).
 */
export function WorkforceReauthDialog({
  open,
  file,
  onClose,
  onSuccess,
}: WorkforceReauthDialogProps) {
  const { t } = useTranslation();
  const savedProvider = readSavedWorkforceProvider(file);
  const savedProject = readSavedProjectId(file);
  const canAutoStart = Boolean(savedProvider && savedProject);

  const [phase, setPhase] = useState<Phase>(canAutoStart ? 'starting' : 'form');
  const [providerInput, setProviderInput] = useState(savedProvider);
  const [projectInput, setProjectInput] = useState(savedProject);
  const [url, setUrl] = useState<string | undefined>(undefined);
  const [state, setState] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [callbackUrl, setCallbackUrl] = useState('');
  const [callbackSubmitting, setCallbackSubmitting] = useState(false);
  const [callbackStatus, setCallbackStatus] = useState<'success' | 'error' | undefined>(undefined);
  const [callbackError, setCallbackError] = useState<string | undefined>(undefined);
  const [callbackValidation, setCallbackValidation] = useState<string | undefined>(undefined);
  const [cancelling, setCancelling] = useState(false);

  const apiRef = useRef<ReturnType<typeof captureWorkforceAuthApi> | null>(null);
  const attemptsRef = useRef(
    createOAuthAttempts({
      setTimeout: (fn, delay) => window.setTimeout(fn, delay),
      clearTimeout: (timer) => window.clearTimeout(timer),
    })
  );
  const activeStateRef = useRef<string | undefined>(undefined);
  const closedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const onSuccessRef = useRef(onSuccess);
  useEffect(() => {
    onCloseRef.current = onClose;
    onSuccessRef.current = onSuccess;
  }, [onClose, onSuccess]);

  const cancelPendingOnServer = useCallback((pendingState?: string) => {
    const targetState = pendingState ?? activeStateRef.current;
    if (!targetState) return;
    if (activeStateRef.current === targetState) {
      activeStateRef.current = undefined;
    }
    const api = apiRef.current;
    if (api) {
      void api.cancel(targetState).catch(() => {});
    }
  }, []);

  const startPolling = useCallback((loginState: string, attempt: OAuthAttempt) => {
    const api = apiRef.current;
    if (!api) return;
    attempt.poll(
      () => api.getStatus(loginState, attempt.signal),
      (res) => {
        if (res.status === 'ok') {
          activeStateRef.current = undefined;
          setUrl(undefined);
          setState(undefined);
          setPhase('success');
          setError(undefined);
          setCallbackUrl('');
          setCallbackSubmitting(false);
          setCallbackStatus(undefined);
          setCallbackError(undefined);
          setCallbackValidation(undefined);
          notifyAuthFilesChanged();
          onSuccessRef.current?.(file);
          return false;
        }
        if (res.status === 'error') {
          activeStateRef.current = undefined;
          attempt.invalidate();
          setUrl(undefined);
          setState(undefined);
          setPhase('error');
          setError(res.error || t('auth_login.antigravity_oauth_status_error'));
          setCallbackUrl('');
          setCallbackSubmitting(false);
          setCallbackStatus(undefined);
          setCallbackError(undefined);
          setCallbackValidation(undefined);
          return false;
        }
        return res.status === 'wait';
      },
      (err) => {
        setPhase('error');
        setError(getErrorMessage(err));
      },
      POLL_INTERVAL_MS
    );
  }, [file, t]);

  const beginStart = useCallback(
    async (input: WorkforceLoginInput) => {
      if (closedRef.current) return;
      const attempt = attemptsRef.current.begin(file.name);
      const api = captureWorkforceAuthApi();
      apiRef.current = api;
      activeStateRef.current = undefined;

      setPhase('starting');
      setUrl(undefined);
      setState(undefined);
      setError(undefined);
      setCancelling(false);
      setCallbackUrl('');
      setCallbackSubmitting(false);
      setCallbackStatus(undefined);
      setCallbackError(undefined);
      setCallbackValidation(undefined);

      try {
        const res = await api.start(input, attempt.signal);
        if (closedRef.current || !attempt.isCurrent()) {
          if (res.state) void api.cancel(res.state).catch(() => {});
          return;
        }
        if (!res.state || !res.url) {
          setPhase('error');
          setError(t('auth_login.missing_state'));
          return;
        }
        activeStateRef.current = res.state;
        setUrl(res.url);
        setState(res.state);
        setPhase('waiting');
        startPolling(res.state, attempt);
      } catch (err: unknown) {
        if (closedRef.current || !attempt.isCurrent()) return;
        setPhase('error');
        setError(getErrorMessage(err));
      }
    },
    [file.name, startPolling, t]
  );

  // Close and clean up on connection switch / logout.
  useEffect(() => {
    const initial = useAuthStore.getState();
    const unsubscribe = useAuthStore.subscribe((current) => {
      if (
        current.isAuthenticated !== initial.isAuthenticated ||
        current.apiBase !== initial.apiBase ||
        current.managementKey !== initial.managementKey
      ) {
        closedRef.current = true;
        attemptsRef.current.invalidateAll();
        cancelPendingOnServer();
        onCloseRef.current();
      }
    });
    const attempts = attemptsRef.current;
    return () => {
      closedRef.current = true;
      unsubscribe();
      attempts.invalidateAll();
      cancelPendingOnServer();
    };
  }, [cancelPendingOnServer]);

  // Auto-start immediately when saved metadata already identifies provider and project.
  useEffect(() => {
    if (!open || !canAutoStart) return;
    const authIndex = String(file.authIndex ?? '').trim() || undefined;
    void beginStart({
      name: file.name,
      authIndex,
    });
  }, [beginStart, canAutoStart, file.authIndex, file.name, open]);

  const handleClose = () => {
    closedRef.current = true;
    attemptsRef.current.invalidateAll();
    cancelPendingOnServer();
    onClose();
  };

  const handleFormSubmit = (nextProvider: string, nextProject: string) => {
    const authIndex = String(file.authIndex ?? '').trim() || undefined;
    void beginStart({
      name: file.name,
      authIndex,
      workforceProvider: nextProvider,
      projectId: nextProject,
    });
  };

  const handleRetry = () => {
    if (canAutoStart) {
      const authIndex = String(file.authIndex ?? '').trim() || undefined;
      void beginStart({
        name: file.name,
        authIndex,
      });
      return;
    }
    setError(undefined);
    setPhase('form');
  };

  const handleCancelActive = async () => {
    const pendingState = state;
    const api = apiRef.current;
    if (!pendingState || !api || cancelling) return;
    const attempt = attemptsRef.current.begin(file.name);
    setCancelling(true);
    setCallbackSubmitting(false);
    setCallbackStatus(undefined);
    setCallbackError(undefined);
    setCallbackValidation(undefined);
    try {
      const res = await api.cancel(pendingState);
      if (closedRef.current || !attempt.isCurrent()) return;
      if (res.cancelled) {
        activeStateRef.current = undefined;
        setUrl(undefined);
        setState(undefined);
        setCancelling(false);
        setError(undefined);
        if (canAutoStart) {
          closedRef.current = true;
          onClose();
        } else {
          setPhase('form');
        }
        return;
      }
    } catch (err: unknown) {
      if (closedRef.current || !attempt.isCurrent()) return;
      setCallbackError(getErrorMessage(err));
    }
    setCancelling(false);
    setPhase('waiting');
    setError(undefined);
    startPolling(pendingState, attempt);
  };

  const handleCallbackSubmit = async () => {
    const attempt = attemptsRef.current.get(file.name);
    const api = apiRef.current;
    if (!attempt?.isCurrent() || !api || !state || callbackStatus === 'success') return;
    const trimmed = callbackUrl.trim();
    if (!trimmed) {
      setCallbackValidation(t('auth_login.oauth_callback_required'));
      return;
    }
    setCallbackSubmitting(true);
    setCallbackStatus(undefined);
    setCallbackError(undefined);
    setCallbackValidation(undefined);
    try {
      await api.submitCallback(state, trimmed, attempt.signal);
      if (closedRef.current || !attempt.isCurrent()) return;
      setCallbackSubmitting(false);
      setCallbackStatus('success');
      if (!attempt.isPolling()) {
        setPhase('waiting');
        setError(undefined);
        startPolling(state, attempt);
      }
    } catch (err: unknown) {
      if (closedRef.current || !attempt.isCurrent()) return;
      setCallbackSubmitting(false);
      setCallbackStatus('error');
      setCallbackError(getErrorMessage(err));
    }
  };

  const identity = deriveAuthFileIdentity(file);
  const inFlow = phase === 'starting' || phase === 'waiting' || (phase === 'error' && Boolean(url));
  const viewKey = phase === 'success' ? 'success' : inFlow ? 'flow' : phase;
  const parts = url ? splitAuthUrl(url) : null;
  const inputId = useId();
  const hintId = useId();
  const feedbackId = useId();

  const callbackDisabled =
    !url || cancelling || phase !== 'waiting' || callbackStatus === 'success';
  const callbackFeedback = callbackValidation
    ? { tone: 'error' as const, message: callbackValidation }
    : callbackStatus === 'error'
      ? {
          tone: 'error' as const,
          message: `${t('auth_login.oauth_callback_status_error')} ${callbackError || ''}`,
        }
      : callbackStatus === 'success' && phase === 'waiting'
        ? { tone: 'success' as const, message: t('auth_login.oauth_callback_status_success') }
        : null;

  return (
    <Modal
      open={open}
      onClose={handleClose}
      width={500}
      className={dialogStyles.dialog}
      title={
        <DialogTitle
          title={t('auth_files.workforce_reauth_title')}
          caption={`${t('auth_login.workforce_title')} · ${t('auth_login.method_browser')}`}
          icon={iconAntigravity}
        />
      }
      footer={
        inFlow ? (
          <div className={dialogStyles.statusBar} data-tone={phase === 'error' ? 'error' : 'waiting'}>
            <p className={dialogStyles.statusText} role="status" aria-live="polite">
              {phase === 'starting' ? (
                <IconLoader2 size={13} className={dialogStyles.spinning} aria-hidden="true" />
              ) : (
                <span className={dialogStyles.statusDot} aria-hidden="true" />
              )}
              <span className={dialogStyles.statusLabel}>
                {phase === 'starting'
                  ? t('auth_login.generating_link')
                  : phase === 'error'
                    ? `${t('auth_login.antigravity_oauth_status_error')} ${error || ''}`
                    : t('auth_login.antigravity_oauth_status_waiting')}
              </span>
            </p>
            {state ? (
              <button
                type="button"
                className={dialogStyles.ghost}
                onClick={() => void handleCancelActive()}
                disabled={cancelling || callbackSubmitting || callbackStatus === 'success'}
              >
                {cancelling && (
                  <IconLoader2 size={13} className={dialogStyles.spinning} aria-hidden="true" />
                )}
                {t('common.cancel')}
              </button>
            ) : (
              <button type="button" className={dialogStyles.ghost} onClick={handleClose}>
                {t('common.cancel')}
              </button>
            )}
          </div>
        ) : undefined
      }
    >
      <div className={dialogStyles.view} key={viewKey}>
        {phase === 'success' ? (
          <div className={dialogStyles.result} role="status">
            <svg className={dialogStyles.successMark} viewBox="0 0 52 52" aria-hidden="true">
              <circle className={dialogStyles.successRing} cx="26" cy="26" r="24" />
              <path className={dialogStyles.successCheck} d="M16 27l7 7 14-15" />
            </svg>
            <div className={dialogStyles.resultTitle}>
              {t('auth_files.workforce_reauth_success')}
            </div>
            <p className={dialogStyles.resultHint}>
              {t('auth_files.workforce_reauth_success_hint', {
                name: identity.primary || stripJsonExtension(file.name),
              })}
            </p>
            <div className={dialogStyles.resultActions}>
              <button type="button" className={dialogStyles.primary} onClick={handleClose}>
                {t('common.done', { defaultValue: t('common.close') })}
              </button>
            </div>
          </div>
        ) : inFlow ? (
          <div className={dialogStyles.stack}>
            <div className={siwcStyles.summary}>
              <span className={siwcStyles.summaryLabel}>
                {t('auth_files.workforce_reauth_target')}
              </span>
              <span
                className={`${siwcStyles.summaryName} ${
                  identity.kind === 'fileName' ? siwcStyles.optionNameMono : ''
                }`}
                title={identity.fullName}
              >
                {identity.primary || stripJsonExtension(file.name)}
              </span>
            </div>
            <ol className={dialogStyles.steps}>
              <li className={dialogStyles.step}>
                <span className={dialogStyles.stepIndex} aria-hidden="true" />
                <div className={dialogStyles.stepBody}>
                  <div className={dialogStyles.stepHead}>
                    <span className={dialogStyles.stepTitle}>
                      {t('auth_login.step_open_auth_page')}
                    </span>
                  </div>
                  <div className={dialogStyles.urlField} aria-busy={!url}>
                    {parts ? (
                      <span className={dialogStyles.urlText} title={url}>
                        <span className={dialogStyles.urlHost}>{parts.host}</span>
                        <span className={dialogStyles.urlRest}>{parts.rest}</span>
                      </span>
                    ) : (
                      <span
                        className={dialogStyles.urlSkeleton}
                        aria-label={t('auth_login.generating_link')}
                      />
                    )}
                    {url && (
                      <CopyButton
                        value={url}
                        label={t('auth_login.antigravity_copy_link')}
                        showLabel
                      />
                    )}
                  </div>
                  <p className={dialogStyles.stepHint}>{t('auth_login.workforce_open_hint')}</p>
                </div>
              </li>
              <li className={dialogStyles.step}>
                <span className={dialogStyles.stepIndex} aria-hidden="true" />
                <div className={dialogStyles.stepBody}>
                  <div className={dialogStyles.stepHead}>
                    <label className={dialogStyles.stepTitle} htmlFor={inputId}>
                      {t('auth_login.oauth_callback_label')}
                    </label>
                  </div>
                  <p className={dialogStyles.stepHint} id={hintId}>
                    {t('auth_login.workforce_callback_hint')}
                  </p>
                  <form
                    className={dialogStyles.callbackRow}
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleCallbackSubmit();
                    }}
                  >
                    <input
                      id={inputId}
                      className={`input ${dialogStyles.callbackInput}`}
                      value={callbackUrl}
                      onChange={(event) => {
                        setCallbackUrl(event.target.value);
                        setCallbackStatus(undefined);
                        setCallbackError(undefined);
                        setCallbackValidation(undefined);
                      }}
                      placeholder={t('auth_login.oauth_callback_placeholder')}
                      disabled={callbackDisabled}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={callbackFeedback?.tone === 'error'}
                      aria-describedby={callbackFeedback ? `${feedbackId} ${hintId}` : hintId}
                    />
                    <button
                      type="submit"
                      className={dialogStyles.secondary}
                      disabled={callbackDisabled || callbackSubmitting}
                    >
                      {callbackSubmitting && (
                        <IconLoader2
                          size={14}
                          className={dialogStyles.spinning}
                          aria-hidden="true"
                        />
                      )}
                      {t('auth_login.oauth_callback_button')}
                    </button>
                  </form>
                  {callbackFeedback && (
                    <p
                      id={feedbackId}
                      className={
                        callbackFeedback.tone === 'error'
                          ? dialogStyles.feedbackError
                          : dialogStyles.feedbackSuccess
                      }
                      role={callbackFeedback.tone === 'error' ? 'alert' : 'status'}
                    >
                      {callbackFeedback.message}
                    </p>
                  )}
                </div>
              </li>
            </ol>
          </div>
        ) : (
          <div className={dialogStyles.stack}>
            <div className={siwcStyles.summary}>
              <span className={siwcStyles.summaryLabel}>
                {t('auth_files.workforce_reauth_target')}
              </span>
              <span
                className={`${siwcStyles.summaryName} ${
                  identity.kind === 'fileName' ? siwcStyles.optionNameMono : ''
                }`}
                title={identity.fullName}
              >
                {identity.primary || stripJsonExtension(file.name)}
              </span>
            </div>
            {phase === 'error' && (
              <div className={dialogStyles.alert} role="alert">
                {t('auth_login.antigravity_oauth_status_error')} {error || ''}
              </div>
            )}
            {phase === 'error' && canAutoStart ? (
              <div>
                <button type="button" className={dialogStyles.primary} onClick={handleRetry}>
                  {t('auth_login.restart_login')}
                </button>
              </div>
            ) : (
              <>
                <p className={dialogStyles.hint}>{t('auth_files.workforce_reauth_legacy_hint')}</p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleFormSubmit(providerInput, projectInput);
                  }}
                >
                  <Input
                    name="workforceProvider"
                    label={t('auth_login.workforce_provider')}
                    placeholder="locations/global/workforcePools/POOL_ID/providers/PROVIDER_ID"
                    value={providerInput}
                    onChange={(event) => setProviderInput(event.target.value)}
                    required
                    maxLength={256}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <Input
                    name="projectId"
                    label={t('auth_login.workforce_project')}
                    value={projectInput}
                    onChange={(event) => setProjectInput(event.target.value)}
                    disabled={Boolean(savedProject)}
                    required
                    maxLength={63}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button type="submit" className={dialogStyles.primary}>
                    {t('auth_login.workforce_generate_link')}
                  </button>
                </form>
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
