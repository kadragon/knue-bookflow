/**
 * KNUE Library Pyxis API Client
 * Handles authentication, charges retrieval, and renewals
 *
 * Trace: spec_id: SPEC-auth-001, SPEC-charges-001, SPEC-renewal-001, SPEC-return-001
 *        task_id: TASK-002, TASK-003, TASK-004, TASK-034
 */

import type {
  AcqRequest,
  AcqRequestsResponse,
  Charge,
  ChargeHistoriesResponse,
  ChargesResponse,
  FetchOptions,
  LibraryItem,
  LibraryItemsResponse,
  LibraryNewBooksResponse,
  LibrarySearchBooksResponse,
  LoginRequest,
  LoginResponse,
  RenewalResponse,
  SessionData,
} from '../types';

const BASE_URL = 'https://lib.knue.ac.kr/pyxis-api';

interface PyxisResponse {
  success: boolean;
  code: string;
  message: string;
}

interface PyxisRequest {
  /** Leads the message of every LibraryApiError this request raises. */
  failure: string;
  /** Send the session credentials; refused before login. */
  authenticated?: boolean;
  /** POST this value as JSON instead of sending a GET. */
  json?: unknown;
  /** statusCode of the error raised when Pyxis answers success: false. */
  rejectedStatus?: number;
  retries?: number;
}

export class LibraryClient {
  constructor(private readonly checkAccount?: () => Promise<void>) {}

  private session: SessionData | null = null;

  /**
   * Authenticate with the library API
   * @param credentials - Login credentials
   * @returns Session data with token and cookies
   */
  async login(credentials: LoginRequest): Promise<SessionData> {
    const { body, headers } = await this.request<LoginResponse>('/api/login', {
      failure: 'Login failed',
      json: credentials,
      rejectedStatus: 401,
      retries: 0,
    });

    if (
      typeof body.data?.accessToken !== 'string' ||
      !body.data.accessToken.trim()
    ) {
      throw new LibraryApiError('Unconfirmed login', 502);
    }
    this.session = {
      accessToken: body.data.accessToken,
      cookies: this.extractCookies(headers),
    };

    return this.session;
  }

  /**
   * Get list of currently borrowed books
   * @returns Array of charge records
   * @throws LibraryApiError when the pages stop bringing new loans before the
   * reported total, or the total changes during a second read as well
   */
  async getCharges(): Promise<Charge[]> {
    const pageSize = 20;
    const charges = await this.collectPages<Charge>(
      async (offset) => {
        const { body } = await this.request<ChargesResponse>(
          `/8/api/charges?max=${pageSize}&offset=${offset}`,
          { failure: 'Failed to fetch charges', authenticated: true },
        );
        return body.data;
      },
      pageSize,
      'Incomplete current charge list',
    );

    console.log(
      `[LibraryClient] Retrieved ${charges.length} charges (paginated)`,
    );
    return charges;
  }

  /**
   * Get one page of charge histories (returned books)
   */
  async getChargeHistories(
    offset = 0,
  ): Promise<ChargeHistoriesResponse['data']> {
    const { body } = await this.request<ChargeHistoriesResponse>(
      `/8/api/charge-histories?max=20&offset=${offset}`,
      { failure: 'Failed to fetch charge histories', authenticated: true },
    );

    if (body.data.list.length === 0 && offset < body.data.totalCount) {
      throw new LibraryApiError('Incomplete charge history', 502);
    }

    console.log(
      `[LibraryClient] Retrieved ${body.data.list.length} charge histories (offset: ${offset})`,
    );
    return body.data;
  }

  /**
   * Get list of acquisition requests (희망도서 신청 내역)
   * @param max - Maximum number of results (default: 20)
   * @param offset - Offset for pagination (default: 0)
   */
  async getAcqRequests(
    max: number = 20,
    offset: number = 0,
  ): Promise<AcqRequestsResponse['data']> {
    const { body } = await this.request<AcqRequestsResponse>(
      `/8/api/acq-requests?max=${max}&offset=${offset}`,
      { failure: 'Failed to fetch acq requests', authenticated: true },
    );
    return body.data;
  }

  /**
   * Get all acquisition requests by paging through all results
   * @param pageSize - Number of items per page (default: 20)
   * @throws LibraryApiError when the pages stop bringing new requests before
   * the reported total, or the total changes during a second read as well
   */
  async getAllAcqRequests(pageSize: number = 20): Promise<AcqRequest[]> {
    const all = await this.collectPages(
      (offset) => this.getAcqRequests(pageSize, offset),
      pageSize,
      'Incomplete acquisition request list',
    );

    console.log(
      `[LibraryClient] Retrieved ${all.length} acq requests (paginated)`,
    );
    return all;
  }

  /**
   * Renew a specific book charge. Sent once: after a lost response the library
   * may already have renewed the loan, so the caller must read it again first.
   * @param chargeId - The ID of the charge to renew
   * @returns Renewal result with updated due date
   */
  async renewCharge(chargeId: number): Promise<RenewalResponse> {
    const { body } = await this.request<RenewalResponse>(
      `/8/api/renew-charges/${chargeId}`,
      {
        failure: 'Renewal failed',
        authenticated: true,
        json: { circulationMethodCode: 'PYXIS' },
        retries: 0,
      },
    );

    return body;
  }

  /**
   * Get list of new books (신착 도서) received within the specified date range
   * @param fromDate - Start date in YYYY-MM-DD format
   * @param toDate - End date in YYYY-MM-DD format
   * @param max - Maximum number of results (default: 20)
   * @param offset - Offset for pagination (default: 0)
   * @returns Full response with list, totalCount, offset, max
   */
  async getNewBooks(
    fromDate: string,
    toDate: string,
    max: number = 20,
    offset: number = 0,
  ): Promise<LibraryNewBooksResponse> {
    const encodedRange = encodeURIComponent(`[${fromDate} TO ${toDate}]`);
    const { body } = await this.request<LibraryNewBooksResponse>(
      `/8/collections/3/search?date_received=${encodedRange}&max=${max}&offset=${offset}`,
      { failure: 'Failed to fetch new books' },
    );

    console.log(
      `[LibraryClient] Retrieved ${body.data.list.length} new books (offset: ${offset}, total: ${body.data.totalCount})`,
    );
    return body;
  }

  /**
   * Search for books in the library
   * @param query - Search query (title, author, ISBN, etc.)
   * @param max - Maximum number of results (default: 20)
   * @param offset - Offset for pagination (default: 0)
   * @returns Search result with books and metadata
   */
  async searchBooks(
    query: string,
    max: number = 20,
    offset: number = 0,
  ): Promise<LibrarySearchBooksResponse> {
    const { body } = await this.request<LibrarySearchBooksResponse>(
      `/8/collections/2/search?all=k|a|${encodeURIComponent(query)}&abc=&max=${max}&offset=${offset}`,
      { failure: 'Failed to search books' },
    );

    console.log(
      `[LibraryClient] Retrieved ${body.data.list.length} search results (total: ${body.data.totalCount})`,
    );
    return body;
  }

  /**
   * Fetch item availability for a biblio id
   * @param biblioId - library biblio identifier
   */
  async getBiblioItems(biblioId: number): Promise<LibraryItem[]> {
    const { body } = await this.request<LibraryItemsResponse>(
      `/8/biblios/${biblioId}/items`,
      { failure: 'Failed to fetch items' },
    );
    return Object.values(body.data || {}).flat();
  }

  /**
   * Read every page of a list and return each item once
   * @param incomplete - Error message when the whole list cannot be read
   */
  private async collectPages<T extends { id: number }>(
    fetchPage: (offset: number) => Promise<{ list: T[]; totalCount: number }>,
    pageSize: number,
    incomplete: string,
  ): Promise<T[]> {
    let offset = 0;
    let expectedTotal: number | undefined;
    let restarted = false;
    // The page order can shift between requests, so an item may come back twice.
    const items = new Map<number, T>();

    while (true) {
      const { list, totalCount } = await fetchPage(offset);

      if (expectedTotal !== undefined && totalCount !== expectedTotal) {
        // An item was added or removed meanwhile, so the earlier pages are stale.
        if (restarted) {
          throw new LibraryApiError(incomplete, 502);
        }
        restarted = true;
        expectedTotal = undefined;
        offset = 0;
        items.clear();
        continue;
      }
      expectedTotal = totalCount;

      const known = items.size;
      for (const item of list) {
        items.set(item.id, item);
      }

      offset += pageSize;

      if (items.size === totalCount) {
        return [...items.values()];
      }
      if (items.size > totalCount || items.size === known) {
        throw new LibraryApiError(incomplete, 502);
      }
    }
  }

  /**
   * Send one Pyxis request and return its body once Pyxis reports success.
   * Pyxis signals failure either by HTTP status or by success: false in a 2xx
   * body; both become a LibraryApiError.
   */
  private async request<T extends PyxisResponse>(
    path: string,
    {
      failure,
      authenticated = false,
      json,
      rejectedStatus = 400,
      retries,
    }: PyxisRequest,
  ): Promise<{ body: T; headers: Headers }> {
    const { response, json: received } = await this.fetchWithResilience(
      `${BASE_URL}${path}`,
      {
        method: json === undefined ? 'GET' : 'POST',
        headers: {
          ...(authenticated ? this.getAuthHeaders() : {}),
          ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: json === undefined ? undefined : JSON.stringify(json),
        retries,
      },
    );

    if (!response.ok) {
      throw new LibraryApiError(
        `${failure} with status ${response.status}`,
        response.status,
      );
    }

    const body = received as T;

    if (body?.success !== true) {
      // A structured negative login result must stop unattended attempts,
      // even if Pyxis changes the rejection code. Do not infer a bad password
      // from a maintenance notice, an invalid envelope or a failed transport.
      if (
        path === '/api/login' &&
        (body?.success !== false ||
          typeof body.code !== 'string' ||
          !body.code.trim() ||
          body.code === 'MAINTENANCE')
      ) {
        throw new LibraryApiError('Unconfirmed login', 502);
      }
      throw new LibraryApiError(
        `${failure}: ${body.message}`,
        rejectedStatus,
        body.code,
      );
    }

    return { body, headers: response.headers };
  }

  /**
   * Extract cookies from response headers
   */
  private extractCookies(headers: Headers): string {
    const setCookieHeaders = headers.getSetCookie?.() || [];

    if (setCookieHeaders.length === 0) {
      // Fallback for environments that don't support getSetCookie
      const setCookie = headers.get('set-cookie');
      if (setCookie) {
        return setCookie
          .split(',')
          .map((cookie) => {
            const parts = cookie.split(';');
            return parts[0].trim();
          })
          .join('; ');
      }
      return '';
    }

    return setCookieHeaders
      .map((cookie) => {
        const parts = cookie.split(';');
        return parts[0].trim();
      })
      .join('; ');
  }

  /**
   * Get headers with authentication credentials
   */
  private getAuthHeaders(): Record<string, string> {
    if (!this.session) {
      throw new LibraryApiError('Not authenticated. Call login() first.', 401);
    }

    return {
      Cookie: this.session.cookies,
      'pyxis-auth-token': this.session.accessToken,
    };
  }

  /**
   * Fetch with timeout and limited retries for transient failures. The timeout
   * also covers reading the JSON body of a successful response.
   */
  private async fetchWithResilience(
    url: string,
    options: FetchOptions,
  ): Promise<{ response: Response; json: unknown }> {
    const {
      retries = 2,
      retryBackoffMs = 200,
      timeoutMs = 5000,
      ...rest
    } = options;

    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
      await this.checkAccount?.();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, {
          method: rest.method,
          headers: rest.headers,
          body: rest.body,
          signal: controller.signal,
          redirect: 'manual',
        });

        // Retry on 5xx only if attempts remain
        if (
          response.status >= 500 &&
          response.status < 600 &&
          attempt < retries
        ) {
          await this.delay(retryBackoffMs * 2 ** attempt);
          continue;
        }

        return {
          response,
          json: response.ok ? await response.json() : undefined,
        };
      } catch (error) {
        lastError = error;
        const isAbort =
          error instanceof DOMException && error.name === 'AbortError';
        // A complete body that is not JSON is an answer, not a transient failure.
        const isTransient =
          isAbort ||
          (error instanceof Error && !(error instanceof SyntaxError));
        if (attempt < retries && isTransient) {
          await this.delay(retryBackoffMs * 2 ** attempt);
          continue;
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Unknown fetch error');
  }

  private async delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * Custom error class for library API errors
 */
export class LibraryApiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public apiCode?: string,
  ) {
    super(message);
    this.name = 'LibraryApiError';
  }
}

/**
 * Create a new library client instance
 */
export function createLibraryClient(
  checkAccount?: () => Promise<void>,
): LibraryClient {
  return new LibraryClient(checkAccount);
}

// Only classify errors at the login boundary. A later 401 can mean session expiry.
export function isLoginRejection(error: unknown) {
  return error instanceof LibraryApiError && error.statusCode === 401;
}
