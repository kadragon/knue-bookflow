// Trace: spec_id: SPEC-frontend-001, task_id: TASK-019
import type {
  ApiResponse,
  BookDetailResponse,
  BookItem,
  BookLookupInfo,
  BookLookupResponse,
  BookRequestsResponse,
  BookRequestViewModel,
  BookSource,
  BranchVolume,
  CatalogBookItem,
  CreateBookRequestPayload,
  CreateManualBookPayload,
  CreateManualBookResponse,
  CreateNoteRequest,
  DueStatus,
  ExternalSearchResponse,
  ExternalSearchResultItem,
  Library,
  LibraryAccount,
  LoanState,
  NewBookItem,
  NewBooksResponse,
  NoteItem,
  NoteResponse,
  NotesResponse,
  PlannedLoanItem,
  PlannedLoanPayload,
  PlannedLoansResponse,
  PracticeSheetResponse,
  ReadingDates,
  ReadStatus,
  SearchBookItem,
  SearchBooksResponse,
  UpdateNoteRequest,
} from '@knue-bookflow/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export type {
  ApiResponse,
  BookDetailResponse,
  BookItem,
  BookLookupInfo,
  BookLookupResponse,
  BookRequestsResponse,
  BookRequestViewModel,
  BookSource,
  BranchVolume,
  CatalogBookItem,
  CreateBookRequestPayload,
  CreateManualBookPayload,
  CreateManualBookResponse,
  DueStatus,
  ExternalSearchResponse,
  ExternalSearchResultItem,
  Library,
  LibraryAccount,
  LoanState,
  NewBookItem,
  NewBooksResponse,
  NoteItem,
  NoteResponse,
  NotesResponse,
  PlannedLoanItem,
  PlannedLoanPayload,
  PlannedLoansResponse,
  ReadStatus,
  SearchBookItem,
  SearchBooksResponse,
};

export const getMe = async (): Promise<{ isAdmin: boolean }> => {
  const res = await fetch('/api/me', {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error('Failed to load current user');
  }
  return res.json();
};

export const getLibraryAccounts = async (): Promise<LibraryAccount[]> => {
  const response = await fetch('/api/library-accounts', { cache: 'no-store' });
  if (!response.ok) throw new ApiError('Failed to load library accounts');
  return (await response.json()).accounts;
};

export class SejongLoginError extends ApiError {
  constructor(
    code: '422' | '502',
    public readonly step: string,
    public readonly expired: boolean,
    public readonly responseKind: string,
  ) {
    super('Failed to verify Sejong login', code);
  }
}

/** Open loans would block sync for this login, so the reader must confirm it. */
export class SejongConfirmationError extends ApiError {
  constructor(public readonly change: boolean) {
    super('Sejong login needs confirmation', '409');
  }
}

export const updateLibraryAccount = async (
  library: Library,
  credentials: {
    loginId: string;
    password: string;
    confirmed?: true;
  } | null,
): Promise<LibraryAccount[]> => {
  const response = await fetch(
    `/api/library-accounts/${library}`,
    credentials
      ? {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(credentials),
          redirect: 'error',
        }
      : { method: 'DELETE', redirect: 'error' },
  );
  if (!response.ok) {
    if (
      credentials &&
      library === 'sejong' &&
      (response.status === 502 || response.status === 422)
    ) {
      const body = await response.json().catch(() => null);
      throw new SejongLoginError(
        response.status === 422 ? '422' : '502',
        typeof body?.step === 'string' ? body.step : '',
        body?.error === 'SESSION_EXPIRED',
        typeof body?.responseKind === 'string' ? body.responseKind : '',
      );
    }
    if (response.status === 409) {
      const body = await response.json().catch(() => null);
      if (
        body?.error === 'CONFIRM_LOGIN_CHANGE' ||
        body?.error === 'CONFIRM_SAME_LOGIN'
      )
        throw new SejongConfirmationError(
          body.error === 'CONFIRM_LOGIN_CHANGE',
        );
    }
    throw new ApiError(
      'Failed to update library account',
      String(response.status),
    );
  }
  return (await response.json()).accounts;
};

export async function getTelegramLinkStatus(): Promise<boolean> {
  const response = await fetch('/api/telegram/link', { cache: 'no-store' });
  if (!response.ok) throw new ApiError('Failed to load Telegram status');
  return (await response.json()).linked;
}

export async function createTelegramLink(): Promise<string> {
  const response = await fetch('/api/telegram/link', {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok) {
    throw new ApiError(
      'Failed to create Telegram link',
      String(response.status),
    );
  }
  const { url } = await response.json();
  if (
    typeof url !== 'string' ||
    !/^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[a-f0-9]{64}$/.test(url)
  ) {
    throw new ApiError('Invalid Telegram link');
  }
  return url;
}

const calendarEndpoint = '/api/calendar-feed';

export async function hasCalendarFeed(): Promise<boolean> {
  const response = await fetch(calendarEndpoint, {
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok) throw new ApiError('Failed to load calendar status');
  return (await response.json()).active;
}

export async function updateCalendarFeed(
  action: 'issue' | 'replace' | 'revoke',
): Promise<string | null> {
  const revoke = action === 'revoke';
  const response = await fetch(calendarEndpoint, {
    cache: 'no-store',
    redirect: 'error',
    ...(revoke
      ? { method: 'DELETE' }
      : {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ replace: action === 'replace' }),
        }),
  });
  if (!response.ok) {
    throw new ApiError(
      'Failed to update calendar feed',
      String(response.status),
    );
  }
  return revoke ? null : (await response.json()).url;
}

export const getBooks = async (): Promise<ApiResponse> => {
  const res = await fetch('/api/books', {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error('Failed to load books');
  }
  return res.json();
};

export const getBook = async (bookId: number): Promise<BookDetailResponse> => {
  const res = await fetch(`/api/books/${bookId}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || 'Failed to load book');
  }
  return res.json();
};

export const updateReadingDates = async (
  bookId: number,
  dates: ReadingDates,
): Promise<ReadingDates> => {
  const res = await fetch(`/api/books/${bookId}/reading-dates`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(dates),
  });
  if (!res.ok) throw new Error('Failed to save reading dates');
  return res.json();
};

export const updateReadStatus = async (
  bookId: number,
  readStatus: ReadStatus,
): Promise<{ success: boolean }> => {
  const res = await fetch(`/api/books/${bookId}/read-status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ readStatus }),
  });

  if (!res.ok) {
    throw new Error('Failed to update read status');
  }

  return res.json();
};

export const triggerWorkflow = async (): Promise<{ message: string }> => {
  const res = await fetch('/trigger', {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error('Failed to trigger workflow');
  }
  return res.json();
};

export const getNotes = async (bookId: number): Promise<NotesResponse> => {
  const res = await fetch(`/api/books/${bookId}/notes`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || 'Failed to load notes');
  }
  return res.json();
};

export const createNote = async (
  bookId: number,
  data: CreateNoteRequest,
): Promise<NoteResponse> => {
  const res = await fetch(`/api/books/${bookId}/notes`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || 'Failed to create note');
  }
  return res.json();
};

export const updateNote = async (
  noteId: number,
  data: UpdateNoteRequest,
): Promise<NoteResponse> => {
  const res = await fetch(`/api/notes/${noteId}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    if (data.proofread_version && (res.status === 404 || res.status === 409)) {
      throw new Error('노트가 변경되거나 삭제되어 제안을 적용할 수 없습니다.');
    }
    throw new Error(error.error || 'Failed to update note');
  }
  return res.json();
};

export const deleteNote = async (
  noteId: number,
): Promise<{ success: boolean }> => {
  const res = await fetch(`/api/notes/${noteId}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || 'Failed to delete note');
  }
  return res.json();
};

export const getNewBooks = async (
  days: number = 30,
  max: number = 50,
  offset: number = 0,
  library: Library = 'knue',
): Promise<NewBooksResponse> => {
  const res = await fetch(
    `/api/new-books?library=${library}&days=${days}&max=${max}&offset=${offset}`,
    {
      headers: { Accept: 'application/json' },
    },
  );
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || 'Failed to load new books');
  }
  return res.json();
};

async function handleApiError(
  response: Response,
  defaultMessage: string,
): Promise<void> {
  if (!response.ok) {
    const body = await response
      .json()
      .catch(() => ({}) as Record<string, unknown>);
    const code = typeof body.code === 'string' ? body.code : undefined;
    const message =
      typeof body.message === 'string'
        ? body.message
        : typeof body.error === 'string'
          ? body.error
          : defaultMessage;
    throw new ApiError(message, code);
  }
}

export const searchBooks = async (
  query: string,
  max: number = 20,
  offset: number = 0,
  library: Library = 'knue',
): Promise<SearchBooksResponse> => {
  const params = new URLSearchParams({
    library,
    query,
    max: max.toString(),
    offset: offset.toString(),
  });
  const res = await fetch(`/api/search?${params}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ error: 'Unknown error' }));
    throw new Error(error.error || 'Failed to search books');
  }
  return res.json();
};

export const getPlannedLoans = async (): Promise<PlannedLoansResponse> => {
  const res = await fetch('/api/planned-loans', {
    headers: { Accept: 'application/json' },
  });
  await handleApiError(res, 'Failed to load planned loans');
  return res.json();
};

export const createPlannedLoan = async (
  payload: PlannedLoanPayload,
): Promise<{ item: PlannedLoanItem }> => {
  const res = await fetch('/api/planned-loans', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  await handleApiError(res, 'Failed to save planned loan');

  return res.json();
};

export const deletePlannedLoan = async (
  id: number,
): Promise<{ success: boolean }> => {
  const res = await fetch(`/api/planned-loans/${id}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });

  await handleApiError(res, 'Failed to delete planned loan');

  return res.json();
};

export const getBookByIsbn = async (
  isbn: string,
  signal?: AbortSignal,
): Promise<BookLookupResponse | null> => {
  const res = await fetch(`/api/isbn/${encodeURIComponent(isbn)}`, {
    signal,
    headers: { Accept: 'application/json' },
  });

  if (res.status === 404) return null;
  await handleApiError(res, 'Failed to fetch book information');

  return res.json();
};

export const searchExternalBooks = async (
  query: string,
  max: number = 10,
  offset: number = 0,
): Promise<ExternalSearchResponse> => {
  const params = new URLSearchParams({
    query,
    max: max.toString(),
    offset: offset.toString(),
  });
  const res = await fetch(`/api/external-search?${params}`, {
    headers: { Accept: 'application/json' },
  });

  await handleApiError(res, 'Failed to search external books');

  return res.json();
};

export const getBookRequests = async (): Promise<BookRequestsResponse> => {
  const res = await fetch('/api/book-requests', {
    headers: { Accept: 'application/json' },
  });

  await handleApiError(res, 'Failed to load book requests');

  return res.json();
};

export const createBookRequest = async (
  payload: CreateBookRequestPayload,
): Promise<{ item: BookRequestViewModel }> => {
  const res = await fetch('/api/book-requests', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  await handleApiError(res, 'Failed to save book request');

  return res.json();
};

export const createManualBook = async (
  payload: CreateManualBookPayload,
): Promise<CreateManualBookResponse> => {
  const res = await fetch('/api/books/manual', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  });

  await handleApiError(res, 'Failed to register book');

  return res.json();
};

export const deleteBookRequest = async (
  id: number,
): Promise<{ success: boolean }> => {
  const res = await fetch(`/api/book-requests/${id}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });

  await handleApiError(res, 'Failed to delete book request');

  return res.json();
};

export const getPracticeNote = async (
  force = false,
): Promise<PracticeSheetResponse | null> => {
  const url = force ? '/api/practice/today?force=1' : '/api/practice/today';
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });

  if (res.status === 404) return null;

  await handleApiError(res, 'Failed to fetch practice note');

  return res.json();
};
