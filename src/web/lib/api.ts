import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiError, L10n } from '../../shared/types'

/** Thrown for every non-2xx response and for network failures (status 0, code 'NETWORK'). */
export class ApiFailure extends Error {
  constructor(
    public status: number,
    public body: ApiError,
  ) {
    super(`${body.error.code}: ${body.error.message.en}`)
    this.name = 'ApiFailure'
  }
  get code(): string {
    return this.body.error.code
  }
}

const failure = (code: string, nl: string, en: string): ApiError => ({ error: { code, message: { nl, en } } })

/** The text to show for anything caught from an API call or mutation. */
export function errorMessage(e: unknown): L10n {
  return e instanceof ApiFailure ? e.body.error.message : { nl: 'Er ging iets mis', en: 'Something went wrong' }
}

/** A flat object of strings, numbers and booleans (an interface such as GlQuery fits); null, undefined and '' are left out of the URL. */
type Query = object

async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(query ?? {})) if (v != null && v !== '') qs.set(k, String(v))
  const headers: Record<string, string> = { 'X-Helder': '1', Accept: 'application/json' }
  const init: RequestInit = { method, headers }
  if (body instanceof FormData) init.body = body // the browser sets the multipart boundary
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  let res: Response
  try {
    res = await fetch(`/api${path}${qs.size ? `?${qs}` : ''}`, init)
  } catch {
    throw new ApiFailure(0, failure('NETWORK', 'Helder is niet bereikbaar. Draait het programma nog?', 'Helder cannot be reached. Is the program still running?'))
  }
  const data: unknown = await res.json().catch(() => undefined)
  if (res.ok) return data as T
  const known = (data as ApiError | undefined)?.error?.message?.nl !== undefined
  throw new ApiFailure(res.status, known ? (data as ApiError) : failure(`HTTP_${res.status}`, 'Er ging iets mis', 'Something went wrong'))
}

/** Typed client for the local API. Paths are relative to /api, e.g. api.get<Meta>('/settings/meta'). */
export const api = {
  get: <T>(path: string, query?: Query) => request<T>('GET', path, undefined, query),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string) => request<T>('DELETE', path),
  upload: <T>(path: string, form: FormData) => request<T>('POST', path, form),
}

/**
 * GET as a query: useApiQuery<Contact[]>('/contacts', { kind: 'customer' }). The key is [path, query], so the same
 * request shares one cache entry on every screen. `enabled: false` waits (for an id, for a choice).
 */
export const useApiQuery = <T>(path: string, query?: Query, options?: { enabled?: boolean; refetchInterval?: number }) =>
  useQuery<T, ApiFailure>({ queryKey: [path, query ?? null], queryFn: () => api.get<T>(path, query), ...options })

/**
 * A change as a mutation: const save = useApiMutation((input: ContactInput) => api.post<Contact>('/contacts', input)).
 * On success every query is refreshed: the database is local, so refetching is cheap, and one booking changes
 * counts, lists and reports alike. What follows for one call goes in save.mutate(input, { onSuccess }).
 */
export function useApiMutation<TInput = void, TResult = unknown>(send: (input: TInput) => Promise<TResult>) {
  const client = useQueryClient()
  return useMutation<TResult, ApiFailure, TInput>({ mutationFn: send, onSuccess: () => void client.invalidateQueries() })
}
