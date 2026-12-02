import { useTranslation } from 'react-i18next';

export function EnterpriseQuotaNotice({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <div className={className}>
      {t('antigravity_quota.enterprise_unavailable')}{' '}
      <a
        href="https://console.cloud.google.com/gemini-enterprise/usage-and-spending"
        target="_blank"
        rel="noopener noreferrer"
      >
        {t('antigravity_quota.enterprise_usage_link')}
      </a>
    </div>
  );
}
