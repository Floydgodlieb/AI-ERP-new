import { useQuery } from '@tanstack/react-query'
import type { Counts, Meta } from '../../shared/types'
import { api, type ApiFailure } from './api'

/** Company, today, accounts, tax codes, bank accounts, AI status. `data` is undefined until (and unless) it loads. */
export const useMeta = () => useQuery<Meta, ApiFailure>({
  queryKey: ['meta'], queryFn: () => api.get<Meta>('/settings/meta'), staleTime: Infinity,
  // the server gives Ollama 150 ms and says 'rules' until it knows: ask once more, or the pill says "AI off" while the model is on
  refetchInterval: (q) => (q.state.data?.ai?.engine === 'rules' && q.state.dataUpdateCount < 2 ? 3000 : false),
})

/** Work-queue counts for the Today card, nav badges and queue headers; refreshed every 30 s. */
export const useCounts = () => useQuery<Counts, ApiFailure>({ queryKey: ['counts'], queryFn: () => api.get<Counts>('/insights/counts'), refetchInterval: 30_000 })
