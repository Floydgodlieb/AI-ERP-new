import { useI18n } from '../../lib/i18n'
import { ConfirmStep } from './ConfirmStep'
import { Dialog } from './Dialog'

/** Rejecting a proposal is final (it is never made again), so the X key and the button ask once. Open while `what` names the proposal. */
export function RejectDialog({ what, onClose, onConfirm, busy, error }: { what: string | null; onClose: () => void; onConfirm: () => void; busy?: boolean; error?: unknown }) {
  const { t } = useI18n()
  return (
    <Dialog size="sm" open={what != null} onClose={onClose} title={t('common.reject.title')}>
      <ConfirmStep
        summary={
          <div className="space-y-2">
            <p className="font-medium break-words">{what}</p>
            <p className="text-ink-2">{t('common.reject.text')}</p>
          </div>
        }
        confirmLabel={t('common.reject.confirm')}
        busy={busy}
        error={error ?? undefined}
        onCancel={onClose}
        onConfirm={onConfirm}
      />
    </Dialog>
  )
}
