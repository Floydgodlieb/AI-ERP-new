import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SearchX } from 'lucide-react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { AppShell } from './components/layout/AppShell'
import { EmptyState, Skeleton, ToastProvider } from './components/ui'
import CommandBar from './features/command'
import { DrillProvider } from './features/drill'
import { ApiFailure } from './lib/api'
import { CommandContext } from './lib/command'
import { LanguageProvider, useI18n } from './lib/i18n'
import BankPage from './pages/bank'
import BooksPage from './pages/books'
import ContactsPage from './pages/contacts'
import ContactDetail from './pages/contacts/Detail'
import ForecastPage from './pages/forecast'
import InboxPage from './pages/inbox'
import InventoryPage from './pages/inventory'
import InventoryDetail from './pages/inventory/Detail'
import OverviewPage from './pages/overview'
import PurchasesPage from './pages/purchases'
import PurchaseDetail from './pages/purchases/Detail'
import PurchaseEditor from './pages/purchases/Editor'
import SalesPage from './pages/sales'
import SalesDetail from './pages/sales/Detail'
import SalesEditor from './pages/sales/Editor'
import SettingsPage from './pages/settings'
import TaxPage from './pages/tax'

// The component showcase is a developer page: keep it out of the main bundle.
const KitchenPage = lazy(() => import('./pages/_kitchen'))

// The server is on this machine: an error answer is final, only an unreachable server is worth a second try.
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: (failures, error) => error instanceof ApiFailure && error.status === 0 && failures < 2 } },
})

function CommandProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const value = useMemo(() => ({ open: () => setOpen(true) }), [])
  return (
    <CommandContext value={value}>
      {children}
      <CommandBar open={open} onClose={() => setOpen(false)} />
    </CommandContext>
  )
}

function NotFound() {
  const { t } = useI18n()
  // no PageHeader here: without this the tab keeps the previous page's name
  useEffect(() => {
    document.title = 'Helder'
  }, [])
  return <EmptyState icon={SearchX} title={t('common.notFound')} />
}

/** Every route inside the shell. Separate from App so it can be rendered under any router. */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<OverviewPage />} />
        <Route path="inbox" element={<InboxPage />} />
        <Route path="sales" element={<SalesPage />} />
        <Route path="sales/new" element={<SalesEditor />} />
        <Route path="sales/:id" element={<SalesDetail />} />
        <Route path="purchases" element={<PurchasesPage />} />
        <Route path="purchases/new" element={<PurchaseEditor />} />
        <Route path="purchases/:id" element={<PurchaseDetail />} />
        <Route path="inventory" element={<InventoryPage />} />
        <Route path="inventory/:id" element={<InventoryDetail />} />
        <Route path="bank" element={<BankPage />} />
        <Route path="forecast" element={<ForecastPage />} />
        <Route path="books" element={<BooksPage />} />
        <Route path="tax" element={<TaxPage />} />
        <Route path="contacts" element={<ContactsPage />} />
        <Route path="contacts/:id" element={<ContactDetail />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route
          path="_kitchen"
          element={
            <Suspense fallback={<Skeleton className="h-40 w-full" />}>
              <KitchenPage />
            </Suspense>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <LanguageProvider>
        <ToastProvider>
          <BrowserRouter>
            <DrillProvider>
              <CommandProvider>
                <AppRoutes />
              </CommandProvider>
            </DrillProvider>
          </BrowserRouter>
        </ToastProvider>
      </LanguageProvider>
    </QueryClientProvider>
  )
}
