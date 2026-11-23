import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { History, LoaderCircle, MessageCircleQuestion, Search, X } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { CommandPicks } from '../../../server/ai/command'
import type { CommandResponse } from '../../../server/routes/ai'
import { ErrorState, IconButton } from '../../components/ui'
import { api, useApiMutation } from '../../lib/api'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'
import { Answer } from './Answer'
import { mergePicks, recentCommands, remember } from './ask'
import { searchCommands, staticCommands, type CommandResult } from './commands'

export interface CommandInputProps {
  value: string
  onChange: (value: string) => void
  /** Arrow keys and Enter are handled by the owner of the result list. */
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void
  /** id of the ResultList this input controls, and of its highlighted row. */
  listId: string
  activeId?: string
}

/** The text box of the palette. It keeps the focus; the highlighted result is announced through aria-activedescendant. */
export function CommandInput({ value, onChange, onKeyDown, listId, activeId }: CommandInputProps) {
  const { t } = useI18n()
  return (
    <label className="flex h-12 min-w-0 flex-1 items-center gap-3 pl-4">
      <Search className="size-4 shrink-0 text-ink-3" aria-hidden />
      <input
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={activeId}
        aria-label={t('command.title')}
        placeholder={t('command.placeholder')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        autoComplete="off"
        spellCheck={false}
        // 16 px: a phone does not zoom in on focus
        className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-ink-3"
      />
    </label>
  )
}

/** How one result looks inside its row. A new kind of result gets its own branch here. */
export function ResultRow({ result }: { result: CommandResult }) {
  return (
    <>
      <result.icon className="size-4 shrink-0 text-ink-3" aria-hidden />
      <span className="min-w-0 flex-1 truncate font-medium">{result.title}</span>
      <span className="shrink-0 text-xs text-ink-3">{result.hint}</span>
    </>
  )
}

export interface ResultListProps {
  /** DOM id; row i gets `${id}-${i}`. */
  id: string
  results: CommandResult[]
  /** Index of the highlighted row. */
  active: number
  onActive: (index: number) => void
  onPick: (result: CommandResult) => void
  /** Shown when there are no results. */
  empty: ReactNode
}

/** The list under the input: highlight follows the arrow keys and the pointer, a click or tap picks. */
export function ResultList({ id, results, active, onActive, onPick, empty }: ResultListProps) {
  const { t } = useI18n()
  if (results.length === 0)
    return (
      <p id={id} role="status" className="px-4 py-8 text-center text-ink-3">
        {empty}
      </p>
    )
  return (
    <ul id={id} role="listbox" aria-label={t('command.results')} className="max-h-[70dvh] overflow-y-auto p-2">
      {results.map((result, i) => (
        <li
          key={result.id}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === active}
          // keep the highlighted row in view while arrowing through a long list
          ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          onMouseMove={() => i !== active && onActive(i)}
          onClick={() => onPick(result)}
          className={cx('flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-3', i === active && 'bg-brand-soft')}
        >
          <ResultRow result={result} />
        </li>
      ))}
    </ul>
  )
}

// Mounted only while the palette is open, so it always starts empty.
function Palette({ onClose }: { onClose: () => void }) {
  const { t, lang } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const listId = useId()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  // the sentence on screen as an answer, with the choices made so far; null = the result list
  const [asked, setAsked] = useState<{ text: string; picks?: CommandPicks } | null>(null)
  const send = useApiMutation((body: { text: string; lang: string; picks?: CommandPicks }) => api.post<CommandResponse>('/ai/command', body))

  const results = useMemo((): CommandResult[] => {
    const text = query.trim()
    const found = searchCommands(staticCommands(lang), query)
    // screens first, so Enter on "bank" still goes to Bank; a sentence matches no screen and is asked at once
    if (text) return [...found, { id: 'ask', title: t('command.ask', { text }), hint: t('command.group.ask'), icon: MessageCircleQuestion, ask: text.slice(0, 500), keywords: '' }]
    return [...recentCommands().map((r, i): CommandResult => ({ id: `recent-${i}`, title: r, hint: t('command.group.recent'), icon: History, ask: r, keywords: '' })), ...found]
  }, [lang, query, t])

  // a link inside an answer (a row, a figure without ledger lines) changes the page: the palette is done
  const opened = useRef(location.key)
  useEffect(() => {
    if (location.key !== opened.current) onClose()
  }, [location.key, onClose])

  const go = (href: string) => {
    onClose()
    navigate(href)
  }
  const ask = (text: string, picks?: CommandPicks) => {
    if (send.isPending) return
    remember(text)
    setQuery(text)
    setAsked({ text, picks })
    send.mutate({ text, lang, picks }, { onSuccess: (r) => r.kind === 'navigate' && go(r.href) })
  }
  const run = (result: CommandResult) => (result.ask ? ask(result.ask) : go(result.to ?? '/'))
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && asked) {
      e.preventDefault()
      ask(asked.text) // Enter on an answer asks again from the start
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (results.length) setActive((active + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length)
    } else if (e.key === 'Enter' && results[active]) {
      e.preventDefault()
      run(results[active])
    }
  }
  return (
    <>
      <div className="flex items-center border-b pr-1">
        <CommandInput
          value={query}
          onChange={(value) => {
            setQuery(value)
            setActive(0)
            setAsked(null) // typing goes back to the list
            send.reset()
          }}
          onKeyDown={onKeyDown}
          listId={listId}
          activeId={!asked && results[active] ? `${listId}-${active}` : undefined}
        />
        {/* a phone has no Esc key */}
        <IconButton icon={X} label={t('common.close')} onClick={onClose} className="md:hidden" />
      </div>
      {!asked ? (
        <ResultList id={listId} results={results} active={active} onActive={setActive} onPick={run} empty={t('command.empty', { query: query.trim() })} />
      ) : (
        <div id={listId} aria-live="polite">
          {send.isPending ? (
            <p role="status" className="flex items-center justify-center gap-2 px-4 py-8 text-ink-2">
              <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              {t('command.thinking')}
            </p>
          ) : send.isError ? (
            <div className="p-4">
              <ErrorState error={send.error} onRetry={() => ask(asked.text, asked.picks)} />
            </div>
          ) : (
            send.data && <Answer r={send.data} onGo={go} onPick={(picks) => ask(asked.text, mergePicks(asked.picks, picks))} onExample={(text) => ask(text)} />
          )}
        </div>
      )}
      <p className="hidden border-t px-4 py-2 text-xs text-ink-3 md:block">{t('command.hint')}</p>
    </>
  )
}

/** The command palette. App.tsx owns `open` and the Ctrl+K / Cmd+K shortcut; Esc and a click outside call onClose. */
export default function CommandBar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      aria-label={t('command.title')}
      onCancel={(e) => {
        e.preventDefault() // Esc asks the shell, which owns `open`
        onClose()
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
      className="mx-auto mt-3 w-[calc(100vw-1.5rem)] max-w-xl flex-col overflow-hidden rounded-xl bg-surface text-ink shadow-lg open:flex md:mt-[12vh]"
    >
      {open && <Palette onClose={onClose} />}
    </dialog>
  )
}
