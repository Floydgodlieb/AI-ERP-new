import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  Ellipsis,
  FileText,
  Inbox,
  Landmark,
  LayoutDashboard,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Percent,
  Search,
  Settings,
  ShoppingCart,
  Sparkles,
  TrendingUp,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import type { Counts } from '../../../shared/types'
import { GlobalDropZone } from '../../features/dropzone'
import { useCommand } from '../../lib/command'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'
import { useCounts, useMeta } from '../../lib/meta'
import { Badge, Drawer, Segmented } from '../ui'

export interface NavItem {
  to: string
  /** t('common.nav.<key>') */
  key: string
  icon: LucideIcon
  /** Which work-queue count shows as a badge. */
  count?: keyof Counts
  /** In the phone tab bar; the rest sits behind "Meer". */
  phone?: boolean
}

export const NAV: NavItem[] = [
  { to: '/', key: 'overview', icon: LayoutDashboard, phone: true },
  { to: '/inbox', key: 'inbox', icon: Inbox, count: 'proposals', phone: true },
  { to: '/sales', key: 'sales', icon: FileText, count: 'overdue_receivables', phone: true },
  { to: '/purchases', key: 'purchases', icon: ShoppingCart },
  { to: '/inventory', key: 'inventory', icon: Package, count: 'reorder' },
  { to: '/bank', key: 'bank', icon: Landmark, count: 'bank_open', phone: true },
  { to: '/forecast', key: 'forecast', icon: TrendingUp },
  { to: '/books', key: 'books', icon: BookOpen },
  { to: '/tax', key: 'tax', icon: Percent },
  { to: '/contacts', key: 'contacts', icon: Users },
  { to: '/settings', key: 'settings', icon: Settings },
]
const COLLAPSED_KEY = 'helder.nav.collapsed'

function Count({ n, className }: { n: number | undefined; className?: string }) {
  return n ? <span className={cx('min-w-5 rounded-full bg-brand px-1.5 text-center text-xs leading-5 font-semibold text-on-brand tabular-nums', className)}>{n > 99 ? '99+' : n}</span> : null
}

/** Frame around every page: sidebar + top bar on desktop, top bar + bottom tabs on a phone. Pages render in <Outlet />. */
export function AppShell() {
  const { t, lang, setLang } = useI18n()
  const command = useCommand()
  const counts = useCounts().data
  const ai = useMeta().data?.ai
  const { pathname } = useLocation()
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === '1')
  const [more, setMore] = useState(false)
  const main = useRef<HTMLElement>(null)

  useEffect(() => localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0'), [collapsed])
  // a new page starts at its top (block body: newer browsers return a promise from scrollTo, and an effect may only return a clean-up)
  useEffect(() => {
    main.current?.scrollTo(0, 0)
  }, [pathname])

  const label = (item: NavItem) => t(`common.nav.${item.key}`)
  const n = (item: NavItem) => (item.count ? counts?.[item.count] : undefined)
  const behindMore = NAV.filter((item) => !item.phone)
  const aiText = ai && (ai.available && ai.engine !== 'rules' ? t('common.ai.local', { model: ai.model ?? ai.engine }) : t('common.ai.off'))
  const CollapseIcon = collapsed ? PanelLeftOpen : PanelLeftClose

  return (
    <div className="flex h-dvh">
      <aside className={cx('hidden shrink-0 flex-col bg-nav text-nav-ink md:flex', collapsed ? 'w-14' : 'w-56')}>
        <div className="flex h-12 shrink-0 items-center gap-2.5 px-3.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-brand text-sm font-bold text-on-brand">H</span>
          {!collapsed && <span className="text-base font-semibold tracking-tight">Helder</span>}
        </div>
        <nav aria-label={t('common.nav.main')} className="flex-1 space-y-0.5 overflow-y-auto p-2">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              title={collapsed ? label(item) : undefined}
              className={({ isActive }) =>
                cx('relative flex h-9 items-center gap-3 rounded-md px-3 font-medium', isActive ? 'bg-nav-hover text-white' : 'text-nav-ink-2 hover:bg-nav-hover hover:text-nav-ink')
              }
            >
              <item.icon className="size-4 shrink-0" aria-hidden />
              {!collapsed && <span className="flex-1 truncate">{label(item)}</span>}
              <Count n={n(item)} className={collapsed ? 'absolute -top-0.5 right-0' : undefined} />
            </NavLink>
          ))}
        </nav>
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          title={t(collapsed ? 'common.nav.expand' : 'common.nav.collapse')}
          aria-label={t(collapsed ? 'common.nav.expand' : 'common.nav.collapse')}
          className="m-2 flex h-9 items-center gap-3 rounded-md px-3 text-nav-ink-2 hover:bg-nav-hover hover:text-nav-ink"
        >
          <CollapseIcon className="size-4 shrink-0" aria-hidden />
        </button>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-surface px-3 md:px-4">
          <span className="text-base font-semibold tracking-tight md:hidden">Helder</span>
          <button
            type="button"
            onClick={command.open}
            aria-label={t('command.trigger')}
            className="ml-auto flex h-10 min-w-10 items-center justify-center gap-2 rounded-md border bg-canvas px-2.5 text-ink-3 hover:border-line-strong md:ml-0 md:h-8 md:w-96 md:max-w-[40vw]"
          >
            <Search className="size-4 shrink-0" aria-hidden />
            <span className="hidden flex-1 truncate text-left md:inline">{t('command.trigger')}</span>
            <kbd className="hidden rounded-sm border bg-surface px-1.5 font-sans text-xs md:inline">{t('command.shortcut')}</kbd>
          </button>
          <div className="flex items-center gap-2 md:ml-auto">
            {aiText && (
              <Badge tone={ai?.available && ai.engine !== 'rules' ? 'ok' : 'neutral'} icon={Sparkles} title={aiText}>
                <span className="md:hidden">AI</span>
                <span className="hidden md:inline">{aiText}</span>
              </Badge>
            )}
            <Segmented
              label={t('common.language')}
              value={lang}
              onChange={setLang}
              options={[
                { value: 'nl', label: 'NL' },
                { value: 'en', label: 'EN' },
              ]}
            />
          </div>
        </header>

        {/* relative: visually hidden (absolute) inputs inside a page must scroll with it, not stretch the document */}
        <main ref={main} className="relative min-h-0 flex-1 overflow-y-auto">
          <div className="p-3 md:p-6">
            <Outlet />
          </div>
        </main>

        <nav aria-label={t('common.nav.main')} className="flex shrink-0 border-t bg-surface pb-[env(safe-area-inset-bottom)] md:hidden">
          {NAV.filter((item) => item.phone).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) => cx('relative flex min-w-0 flex-1 flex-col items-center gap-0.5 py-1.5 text-xs font-medium', isActive ? 'text-brand' : 'text-ink-3')}
            >
              <item.icon className="size-5" aria-hidden />
              <span className="max-w-full truncate">{label(item)}</span>
              <Count n={n(item)} className="absolute top-0.5 left-1/2 ml-1.5" />
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setMore(true)}
            className={cx(
              'relative flex min-w-0 flex-1 flex-col items-center gap-0.5 py-1.5 text-xs font-medium',
              behindMore.some((item) => pathname.startsWith(item.to)) ? 'text-brand' : 'text-ink-3',
            )}
          >
            <Ellipsis className="size-5" aria-hidden />
            {t('common.nav.more')}
            <Count n={behindMore.reduce((sum, item) => sum + (n(item) ?? 0), 0)} className="absolute top-0.5 left-1/2 ml-1.5" />
          </button>
        </nav>
      </div>

      <GlobalDropZone />
      <Drawer open={more} onClose={() => setMore(false)} title={t('common.nav.more')}>
        <nav aria-label={t('common.nav.more')} className="grid gap-1">
          {behindMore.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => setMore(false)}
              className={({ isActive }) => cx('flex h-11 items-center gap-3 rounded-md px-3 text-base font-medium', isActive ? 'bg-brand-soft text-brand' : 'hover:bg-sunken')}
            >
              <item.icon className="size-5 shrink-0" aria-hidden />
              <span className="flex-1">{label(item)}</span>
              <Count n={n(item)} />
            </NavLink>
          ))}
        </nav>
      </Drawer>
    </div>
  )
}
