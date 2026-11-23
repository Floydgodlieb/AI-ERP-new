import { useState } from 'react'
import { FileUp, LoaderCircle } from 'lucide-react'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'

export interface DropZoneProps {
  /** Dropped or picked files. Dropped files are not filtered by `accept`: the server decides what it can read. */
  onFiles: (files: File[]) => void
  /** For the file picker, e.g. ".pdf,.xml,.eml,.txt". */
  accept?: string
  /** Default true. */
  multiple?: boolean
  /** Upload running: spinner, picker disabled. */
  busy?: boolean
  /** Default: "Sleep bestanden hierheen" / "of klik om te kiezen". */
  title?: string
  hint?: string
}

/** Drop target that is also a file picker (click, tap or keyboard). */
export function DropZone({ onFiles, accept, multiple = true, busy, title, hint }: DropZoneProps) {
  const { t } = useI18n()
  const [over, setOver] = useState(false)
  const take = (list: FileList | null) => {
    if (list?.length && !busy) onFiles(multiple ? [...list] : [list[0]])
  }
  const Icon = busy ? LoaderCircle : FileUp
  return (
    <label
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        take(e.dataTransfer.files)
      }}
      className={cx(
        'flex cursor-pointer flex-col items-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors focus-within:border-brand',
        over ? 'border-brand bg-brand-soft' : 'border-line-strong bg-surface hover:bg-sunken',
      )}
    >
      <Icon className={cx('size-6 text-ink-3', busy && 'animate-spin')} aria-hidden />
      <span className="font-medium">{title ?? t('common.drop.title')}</span>
      <span className="text-xs text-ink-3">{hint ?? t('common.drop.hint')}</span>
      <input
        type="file"
        className="sr-only"
        accept={accept}
        multiple={multiple}
        disabled={busy}
        onChange={(e) => {
          take(e.target.files)
          e.target.value = '' // so picking the same file again fires a change
        }}
      />
    </label>
  )
}
