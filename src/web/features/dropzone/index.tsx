// Messy input in, draft out: a file dropped anywhere in the app goes to the inbox.
import { useEffect, useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import type { UploadedDocument } from '../../../server/routes/ai'
import { useToast } from '../../components/ui'
import { api, errorMessage, useApiMutation } from '../../lib/api'
import { useI18n } from '../../lib/i18n'

/** True when a drag carries files (not selected text or a link). */
export const hasFiles = (types: readonly string[] | undefined | null): boolean => !!types && Array.from(types).includes('Files')

/** How many of an upload are new and how many were dropped before (the server returns those unchanged). */
export const countUploaded = (docs: Pick<UploadedDocument, 'existing'>[]) => ({ fresh: docs.filter((d) => !d.existing).length, known: docs.filter((d) => d.existing).length })

/** Send files to the inbox and say so in a toast that links there. Used by the global drop zone and the inbox's own button. */
export function useUpload() {
  const { t, tl } = useI18n()
  const toast = useToast()
  const navigate = useNavigate()
  const send = useApiMutation((files: File[]) => {
    const form = new FormData()
    for (const f of files) form.append('files', f)
    return api.upload<UploadedDocument[]>('/ai/documents', form)
  })
  const upload = (files: File[]) => {
    if (!files.length || send.isPending) return
    send.mutate(files, {
      onSuccess: (docs) => {
        const { fresh, known } = countUploaded(docs)
        const message = [fresh > 0 && t(fresh === 1 ? 'inbox.drop.added1' : 'inbox.drop.added', { n: fresh }), known > 0 && t(known === 1 ? 'inbox.drop.known1' : 'inbox.drop.known', { n: known })].filter(Boolean).join(' ')
        toast(message, { tone: fresh ? 'ok' : 'info', action: { label: t('inbox.drop.open'), run: () => navigate('/inbox?tab=documents') } })
      },
      onError: (e) => toast(tl(errorMessage(e)), { tone: 'danger' }),
    })
  }
  return { upload, busy: send.isPending }
}

/** Mounted once in the shell. A zone of a page's own (bank import) that takes the drop wins: it prevents the default first. */
export function GlobalDropZone() {
  const { t } = useI18n()
  const { upload } = useUpload()
  const [over, setOver] = useState(false)
  const latest = useRef(upload)
  latest.current = upload

  useEffect(() => {
    let depth = 0 // dragenter/dragleave fire for every element the pointer crosses
    const files = (e: DragEvent) => hasFiles(e.dataTransfer?.types)
    const enter = (e: DragEvent) => {
      if (!files(e)) return
      depth++
      setOver(true)
    }
    const leave = (e: DragEvent) => {
      if (!files(e)) return
      depth = Math.max(depth - 1, 0)
      if (depth === 0) setOver(false)
    }
    const allow = (e: DragEvent) => {
      if (files(e)) e.preventDefault() // without this the browser opens the file instead of dropping it
    }
    const drop = (e: DragEvent) => {
      depth = 0
      setOver(false)
      if (!files(e) || e.defaultPrevented) return
      e.preventDefault()
      latest.current([...(e.dataTransfer?.files ?? [])])
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', allow)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', allow)
      window.removeEventListener('drop', drop)
    }
  }, [])

  if (!over) return null
  return (
    // pointer-events-none: the page underneath keeps receiving the drag, so its own drop zones still work
    <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-brand/10 p-4">
      <div className="flex max-w-full flex-col items-center gap-1 rounded-xl border-2 border-dashed border-brand bg-surface px-8 py-6 text-center shadow-lg">
        <FileUp className="size-8 text-brand" aria-hidden />
        <p className="text-base font-semibold">{t('inbox.drop.release')}</p>
        <p className="text-ink-2">{t('inbox.drop.releaseHint')}</p>
      </div>
    </div>
  )
}
