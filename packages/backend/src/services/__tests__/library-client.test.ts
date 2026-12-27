/**
 * Library client tests
 * Trace: spec_id: SPEC-auth-001, SPEC-charges-001, SPEC-loan-plan-002
 *        task_id: TASK-009, TASK-061
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryApiError, LibraryClient } from '../library-client';

// Mock fetch globally
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

describe('LibraryClient', () => {
  let client: LibraryClient;

  beforeEach(() => {
    client = new LibraryClient();
    mockFetch.mockReset();
  });

  describe('login', () => {
    it('should authenticate successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          code: 'success',
          message: 'Login successful',
          data: {
            accessToken: 'test-token-123',
            id: 'user1',
            name: 'Test User',
          },
        }),
        headers: new Headers({
          'set-cookie': 'session=abc123; Path=/',
        }),
      });

      const session = await client.login({
        loginId: 'testuser',
        password: 'testpass',
      });

      expect(session.accessToken).toBe('test-token-123');
      expect(mockFetch).toHaveBeenCalledWith(
        'https://lib.knue.ac.kr/pyxis-api/api/login',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ loginId: 'testuser', password: 'testpass' }),
        }),
      );
    });

    it('does not follow a login redirect with credentials', async () => {
      mockFetch.mockResolvedValueOnce(
        new Response(null, {
          status: 307,
          headers: { Location: 'https://synthetic.invalid/' },
        }),
      );
      await expect(
        client.login({ loginId: 'user', password: 'pass' }),
      ).rejects.toMatchObject({ statusCode: 307 });
      expect(mockFetch).toHaveBeenCalledOnce();
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ redirect: 'manual' }),
      );
    });

    it('should throw error on invalid credentials', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: false,
          code: 'INVALID_CREDENTIALS',
          message: 'Invalid username or password',
          data: null,
        }),
        headers: new Headers(),
      });

      await expect(
        client.login({ loginId: 'wrong', password: 'wrong' }),
      ).rejects.toThrow(LibraryApiError);
    });

    it('should throw error on network failure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
      });

      await expect(
        client.login({ loginId: 'user', password: 'pass' }),
      ).rejects.toThrow('Login failed with status 500');
    });
  });

  describe('getCharges', () => {
    beforeEach(async () => {
      // Login first
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { accessToken: 'token', id: '1', name: 'User' },
        }),
        headers: new Headers({ 'set-cookie': 'session=abc' }),
      });
      await client.login({ loginId: 'user', password: 'pass' });
      mockFetch.mockReset();
    });

    it('should fetch charges successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            list: [
              {
                id: 1,
                barcode: '123',
                biblio: {
                  id: 1,
                  titleStatement: 'Test Book',
                  isbn: '1234567890',
                  thumbnail: null,
                },
                branch: {
                  id: 1,
                  name: 'Test Library',
                  alias: 'Test',
                  libraryCode: '123456',
                  sortOrder: 1,
                },
                callNo: '000',
                chargeDate: '2025-01-01',
                dueDate: '2025-01-15',
                overdueDays: 0,
                renewCnt: 0,
                holdCnt: 0,
                isMediaCharge: false,
                supplementNote: null,
                isRenewed: false,
                isRenewable: true,
              },
            ],
            totalCount: 1,
          },
        }),
      });

      const charges = await client.getCharges();

      expect(charges).toHaveLength(1);
      expect(charges[0].biblio.titleStatement).toBe('Test Book');
      expect(mockFetch).toHaveBeenCalledWith(
        'https://lib.knue.ac.kr/pyxis-api/8/api/charges?max=20&offset=0',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            'pyxis-auth-token': 'token',
          }),
        }),
      );
    });

    it('rejects an incomplete current charge list', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          data: { list: [], totalCount: 1 },
        }),
      });

      await expect(client.getCharges()).rejects.toThrow(
        'Incomplete current charge list',
      );
    });

    const mockChargePages = (totalCount: number, pages: number[][]) => {
      for (const ids of pages) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: { list: ids.map((id) => ({ id })), totalCount },
          }),
        });
      }
    };
    const firstPage = Array.from({ length: 20 }, (_, index) => index + 1);

    it('rejects a nonempty loan page that reports no current loans', async () => {
      mockChargePages(0, [[1]]);

      await expect(client.getCharges()).rejects.toMatchObject({
        message: 'Incomplete current charge list',
        statusCode: 502,
      });
    });

    it('rejects a list where a repeated loan hides a missing one', async () => {
      mockChargePages(21, [firstPage, [20]]);

      await expect(client.getCharges()).rejects.toThrow(
        'Incomplete current charge list',
      );
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('returns a loan repeated across pages once', async () => {
      mockChargePages(21, [firstPage, [20, 21]]);

      const charges = await client.getCharges();

      expect(charges.map(({ id }) => id)).toEqual([...firstPage, 21]);
    });

    it('reads the list again when the total changes between pages', async () => {
      const afterReturn = [...firstPage.slice(1), 21];
      mockChargePages(21, [firstPage]);
      mockChargePages(20, [[], afterReturn]);

      const charges = await client.getCharges();

      expect(charges.map(({ id }) => id)).toEqual(afterReturn);
      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(
        [0, 20, 0].map((offset) =>
          expect.stringMatching(new RegExp(`offset=${offset}$`)),
        ),
      );
    });

    it('rejects a list whose total changes again on the second read', async () => {
      mockChargePages(21, [firstPage]);
      mockChargePages(22, [[21, 22], firstPage]);
      mockChargePages(21, [[21]]);

      await expect(client.getCharges()).rejects.toMatchObject({
        name: 'LibraryApiError',
        message: 'Incomplete current charge list',
        statusCode: 502,
      });
      expect(mockFetch).toHaveBeenCalledTimes(4);
    });

    it('should paginate when more than one page of charges', async () => {
      // first login response
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { accessToken: 'token', id: '1', name: 'User' },
        }),
        headers: new Headers({ 'set-cookie': 'session=abc' }),
      });
      await client.login({ loginId: 'user', password: 'pass' });
      mockFetch.mockReset();

      // first page
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            list: [
              {
                id: 1,
                barcode: '123',
                biblio: {
                  id: 1,
                  titleStatement: 'Book 1',
                  isbn: '111',
                  thumbnail: null,
                },
                branch: {
                  id: 1,
                  name: 'Test',
                  alias: 'T',
                  libraryCode: '123',
                  sortOrder: 1,
                },
                callNo: '000',
                chargeDate: '2025-01-01',
                dueDate: '2025-01-15',
                overdueDays: 0,
                renewCnt: 0,
                holdCnt: 0,
                isMediaCharge: false,
                supplementNote: null,
                isRenewed: false,
                isRenewable: true,
              },
            ],
            totalCount: 2,
          },
        }),
      });

      // second page
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            list: [
              {
                id: 2,
                barcode: '124',
                biblio: {
                  id: 2,
                  titleStatement: 'Book 2',
                  isbn: '222',
                  thumbnail: null,
                },
                branch: {
                  id: 1,
                  name: 'Test',
                  alias: 'T',
                  libraryCode: '123',
                  sortOrder: 1,
                },
                callNo: '000',
                chargeDate: '2025-01-02',
                dueDate: '2025-01-16',
                overdueDays: 0,
                renewCnt: 0,
                holdCnt: 0,
                isMediaCharge: false,
                supplementNote: null,
                isRenewed: false,
                isRenewable: true,
              },
            ],
            totalCount: 2,
          },
        }),
      });

      const charges = await client.getCharges();

      expect(charges).toHaveLength(2);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe('getChargeHistories', () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { accessToken: 'token', id: '1', name: 'User' },
        }),
        headers: new Headers({ 'set-cookie': 'session=abc' }),
      });
      await client.login({ loginId: 'user', password: 'pass' });
      mockFetch.mockReset();
    });

    it('rejects a missing history page before the reported total', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { list: [], totalCount: 41 },
        }),
      });

      await expect(client.getChargeHistories(20)).rejects.toThrow(
        'Incomplete charge history',
      );
    });

    it('fetches a page of charge histories (max 20) with its total', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            list: [
              {
                id: 1,
                barcode: '123',
                biblio: {
                  id: 1,
                  titleStatement: 'Returned Book 1',
                  isbn: '111',
                  thumbnail: null,
                },
                chargeDate: '2025-07-01',
                dueDate: '2025-07-21',
                dischargeDate: '2025-07-15',
                chargeType: { id: 1, name: '일반대출' },
                dischargeType: { id: 1, name: '정상반납', code: 'RETURN' },
                supplementNote: null,
              },
              {
                id: 2,
                barcode: '124',
                biblio: {
                  id: 2,
                  titleStatement: 'Returned Book 2',
                  isbn: '222',
                  thumbnail: null,
                },
                chargeDate: '2025-07-05',
                dueDate: '2025-07-25',
                dischargeDate: '2025-07-20',
                chargeType: { id: 1, name: '일반대출' },
                dischargeType: { id: 1, name: '정상반납', code: 'RETURN' },
                supplementNote: null,
              },
            ],
            totalCount: 2,
          },
        }),
      });

      const { list, totalCount } = await client.getChargeHistories(20);

      expect(list).toHaveLength(2);
      expect(totalCount).toBe(2);
      expect(list[0].dischargeDate).toBe('2025-07-15');
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://lib.knue.ac.kr/pyxis-api/8/api/charge-histories?max=20&offset=20',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            'pyxis-auth-token': 'token',
          }),
        }),
      );
    });
  });

  describe('getBiblioItems', () => {
    it('fetches and flattens items list (TEST-loan-plan-008)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          code: 'success.retrieved',
          message: '조회되었습니다.',
          data: {
            1: [
              {
                id: 753165,
                circulationState: { code: 'READY', isCharged: false },
                dueDate: null,
              },
            ],
            2: [
              {
                id: 753166,
                circulationState: { code: 'LOAN', isCharged: true },
                dueDate: '2025-12-20',
              },
            ],
          },
        }),
      });

      const items = await client.getBiblioItems(7894566);

      expect(items).toHaveLength(2);
      expect(items[0].circulationState?.code).toBe('READY');
      expect(mockFetch).toHaveBeenCalledWith(
        'https://lib.knue.ac.kr/pyxis-api/8/biblios/7894566/items',
        expect.objectContaining({ method: 'GET' }),
      );
    });

    it('throws LibraryApiError on failure response (TEST-loan-plan-008)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: false, code: 'error', message: 'fail' }),
      });

      await expect(client.getBiblioItems(1)).rejects.toThrow('fail');
    });
  });

  describe('getAcqRequests / getAllAcqRequests', () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { accessToken: 'token', id: '1', name: 'User' },
        }),
        headers: new Headers({ 'set-cookie': 'session=abc' }),
      });
      await client.login({ loginId: 'user', password: 'pass' });
      mockFetch.mockReset();
    });

    it('fetches acq requests with auth headers', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          code: 'success.retrieved',
          message: 'ok',
          data: {
            totalCount: 1,
            offset: 0,
            max: 20,
            list: [
              {
                id: 1,
                biblio: {
                  id: 100,
                  titleStatement: '희망도서',
                  author: '저자',
                  publication: '서울 : 출판사, 2025',
                  isbn: '9780000000001',
                },
                branch: {
                  id: 1,
                  name: '한국교원대학교도서관',
                  alias: '한국',
                  libraryCode: '243012',
                  sortOrder: 1,
                },
                acqState: { id: 5, code: 'REGISTRATION', name: '등록' },
                itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
                dateCreated: '2025-12-29 22:38:47',
                materialType: {
                  id: 1,
                  code: 'BK',
                  name: '단행본',
                  myParent: null,
                },
              },
            ],
          },
        }),
      });

      const result = await client.getAcqRequests();

      expect(result.list).toHaveLength(1);
      expect(result.totalCount).toBe(1);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://lib.knue.ac.kr/pyxis-api/8/api/acq-requests?max=20&offset=0',
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            'pyxis-auth-token': 'token',
          }),
        }),
      );
    });

    it('paginates through all acq requests', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          code: 'success.retrieved',
          message: 'ok',
          data: {
            totalCount: 2,
            offset: 0,
            max: 1,
            list: [
              {
                id: 1,
                biblio: {
                  id: 100,
                  titleStatement: '희망도서1',
                  author: '저자1',
                  publication: '서울 : 출판사, 2025',
                  isbn: '9780000000001',
                },
                branch: null,
                acqState: null,
                itemState: { id: 5, code: 'ON_SHELF', name: '배가완료' },
                dateCreated: '2025-12-29 22:38:47',
                materialType: null,
              },
            ],
          },
        }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          code: 'success.retrieved',
          message: 'ok',
          data: {
            totalCount: 2,
            offset: 1,
            max: 1,
            list: [
              {
                id: 2,
                biblio: {
                  id: 101,
                  titleStatement: '희망도서2',
                  author: '저자2',
                  publication: '서울 : 출판사, 2025',
                  isbn: '9780000000002',
                },
                branch: null,
                acqState: null,
                itemState: { id: 6, code: 'LOAN', name: '대출중' },
                dateCreated: '2025-12-29 22:39:47',
                materialType: null,
              },
            ],
          },
        }),
      });

      const result = await client.getAllAcqRequests(1);

      expect(result).toHaveLength(2);
      expect(result.map((item) => item.id)).toEqual([1, 2]);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('rejects an acquisition request list that ends before its total', async () => {
      for (const list of [[{ id: 1 }], []]) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: async () => ({ success: true, data: { list, totalCount: 2 } }),
        });
      }

      await expect(client.getAllAcqRequests(1)).rejects.toMatchObject({
        name: 'LibraryApiError',
        message: 'Incomplete acquisition request list',
        statusCode: 502,
      });
    });

    const mockRequestPages = (pages: [totalCount: number, ids: number[]][]) => {
      for (const [totalCount, ids] of pages) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: { list: ids.map((id) => ({ id })), totalCount },
          }),
        });
      }
    };

    it('rejects extra distinct requests across pages with a stable total', async () => {
      mockRequestPages([
        [3, [1, 2]],
        [3, [3, 4]],
      ]);

      await expect(client.getAllAcqRequests(2)).rejects.toMatchObject({
        message: 'Incomplete acquisition request list',
        statusCode: 502,
      });
    });

    it('rejects a list where a repeated request hides a missing one', async () => {
      mockRequestPages([
        [3, [1, 2]],
        [3, [2]],
      ]);

      await expect(client.getAllAcqRequests(2)).rejects.toMatchObject({
        name: 'LibraryApiError',
        message: 'Incomplete acquisition request list',
        statusCode: 502,
      });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('returns a request repeated across pages once', async () => {
      mockRequestPages([
        [3, [1, 2]],
        [3, [2, 3]],
      ]);

      const requests = await client.getAllAcqRequests(2);

      expect(requests.map(({ id }) => id)).toEqual([1, 2, 3]);
    });

    it('reads the list again when a request is withdrawn between pages', async () => {
      mockRequestPages([
        [3, [1, 2]],
        [2, []],
        [2, [2, 3]],
      ]);

      const requests = await client.getAllAcqRequests(2);

      expect(requests.map(({ id }) => id)).toEqual([2, 3]);
    });

    it('throws LibraryApiError when acq request API reports failure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: false,
          code: 'error',
          message: 'acq failed',
          data: null,
        }),
      });

      await expect(client.getAcqRequests()).rejects.toThrow('acq failed');
    });
  });

  describe('renewCharge', () => {
    beforeEach(async () => {
      // Login first
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { accessToken: 'token', id: '1', name: 'User' },
        }),
        headers: new Headers({ 'set-cookie': 'session=abc' }),
      });
      await client.login({ loginId: 'user', password: 'pass' });
      mockFetch.mockReset();
    });

    it('should renew charge successfully', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            id: 123,
            renewCnt: 1,
            dueDate: '2025-01-29',
          },
        }),
      });

      const result = await client.renewCharge(123);

      expect(result.data.dueDate).toBe('2025-01-29');
      expect(result.data.renewCnt).toBe(1);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://lib.knue.ac.kr/pyxis-api/8/api/renew-charges/123',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ circulationMethodCode: 'PYXIS' }),
        }),
      );
    });

    it('should handle renewal failure', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: false,
          code: 'RESERVED',
          message: 'Book is reserved by another user',
        }),
      });

      await expect(client.renewCharge(123)).rejects.toThrow('Book is reserved');
    });

    it.each([
      {
        name: 'a 5xx answer',
        respond: async () => ({ ok: false, status: 500 }),
        error: 'Renewal failed with status 500',
      },
      {
        name: 'a network error',
        respond: async () => {
          throw new TypeError('fetch failed');
        },
        error: 'fetch failed',
      },
    ])('sends the renewal once after $name', async ({ respond, error }) => {
      mockFetch.mockImplementation(respond);

      await expect(client.renewCharge(123)).rejects.toThrow(error);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('Pyxis response protocol', () => {
    const CREDENTIALS = { loginId: 'user', password: 'pass' };
    const AUTH_HEADERS = { Cookie: 'session=abc', 'pyxis-auth-token': 'token' };
    const JSON_HEADERS = { 'Content-Type': 'application/json' };

    type Operation = {
      name: string;
      run: (client: LibraryClient) => Promise<unknown>;
      url: string;
      method: 'GET' | 'POST';
      headers: Record<string, string>;
      needsLogin: boolean;
      failure: string;
      rejectedStatus: number;
    };

    const operations: Operation[] = [
      {
        name: 'login',
        run: (c) => c.login(CREDENTIALS),
        url: '/api/login',
        method: 'POST',
        headers: JSON_HEADERS,
        needsLogin: false,
        failure: 'Login failed',
        rejectedStatus: 401,
      },
      {
        name: 'getCharges',
        run: (c) => c.getCharges(),
        url: '/8/api/charges?max=20&offset=0',
        method: 'GET',
        headers: AUTH_HEADERS,
        needsLogin: true,
        failure: 'Failed to fetch charges',
        rejectedStatus: 400,
      },
      {
        name: 'getChargeHistories',
        run: (c) => c.getChargeHistories(),
        url: '/8/api/charge-histories?max=20&offset=0',
        method: 'GET',
        headers: AUTH_HEADERS,
        needsLogin: true,
        failure: 'Failed to fetch charge histories',
        rejectedStatus: 400,
      },
      {
        name: 'getAllAcqRequests',
        run: (c) => c.getAllAcqRequests(),
        url: '/8/api/acq-requests?max=20&offset=0',
        method: 'GET',
        headers: AUTH_HEADERS,
        needsLogin: true,
        failure: 'Failed to fetch acq requests',
        rejectedStatus: 400,
      },
      {
        name: 'renewCharge',
        run: (c) => c.renewCharge(5),
        url: '/8/api/renew-charges/5',
        method: 'POST',
        headers: { ...AUTH_HEADERS, ...JSON_HEADERS },
        needsLogin: true,
        failure: 'Renewal failed',
        rejectedStatus: 400,
      },
      {
        name: 'getNewBooks',
        run: (c) => c.getNewBooks('2026-01-01', '2026-01-31', 50, 100),
        url: '/8/collections/3/search?date_received=%5B2026-01-01%20TO%202026-01-31%5D&max=50&offset=100',
        method: 'GET',
        headers: {},
        needsLogin: false,
        failure: 'Failed to fetch new books',
        rejectedStatus: 400,
      },
      {
        name: 'searchBooks',
        run: (c) => c.searchBooks('한국 교육', 10, 30),
        url: '/8/collections/2/search?all=k|a|%ED%95%9C%EA%B5%AD%20%EA%B5%90%EC%9C%A1&abc=&max=10&offset=30',
        method: 'GET',
        headers: {},
        needsLogin: false,
        failure: 'Failed to search books',
        rejectedStatus: 400,
      },
      {
        name: 'getBiblioItems',
        run: (c) => c.getBiblioItems(7),
        url: '/8/biblios/7/items',
        method: 'GET',
        headers: {},
        needsLogin: false,
        failure: 'Failed to fetch items',
        rejectedStatus: 400,
      },
    ];

    async function clientFor({ needsLogin }: Operation) {
      if (needsLogin) {
        mockFetch.mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            success: true,
            data: { accessToken: 'token', id: '1', name: 'User' },
          }),
          headers: new Headers({ 'set-cookie': 'session=abc; Path=/' }),
        });
        await client.login(CREDENTIALS);
        mockFetch.mockReset();
      }
      return client;
    }

    it.each(operations)('$name reports an HTTP failure', async (operation) => {
      const target = await clientFor(operation);
      mockFetch.mockResolvedValue({ ok: false, status: 404 });

      const error = await operation.run(target).catch((e) => e);

      expect(error).toBeInstanceOf(LibraryApiError);
      expect(error).toMatchObject({
        message: `${operation.failure} with status 404`,
        statusCode: 404,
        apiCode: undefined,
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe(`https://lib.knue.ac.kr/pyxis-api${operation.url}`);
      expect(init.method).toBe(operation.method);
      expect(init.headers ?? {}).toEqual(operation.headers);
    });

    it.each(operations)(
      '$name reports a rejected request',
      async (operation) => {
        const target = await clientFor(operation);
        mockFetch.mockResolvedValue({
          ok: true,
          json: async () => ({
            success: false,
            code: 'error.denied',
            message: 'denied',
            data: null,
          }),
          headers: new Headers(),
        });

        const error = await operation.run(target).catch((e) => e);

        expect(error).toBeInstanceOf(LibraryApiError);
        expect(error).toMatchObject({
          message: `${operation.failure}: denied`,
          statusCode: operation.rejectedStatus,
          apiCode: 'error.denied',
        });
      },
    );

    it.each(operations.filter((operation) => operation.needsLogin))(
      '$name sends nothing before login',
      async (operation) => {
        await expect(operation.run(client)).rejects.toMatchObject({
          name: 'LibraryApiError',
          message: 'Not authenticated. Call login() first.',
          statusCode: 401,
        });
        expect(mockFetch).not.toHaveBeenCalled();
      },
    );

    it.each([
      { name: 'login', attempts: 1, run: operations[0].run },
      { name: 'getBiblioItems', attempts: 3, run: operations[7].run },
    ])('$name stops after $attempts attempts on 5xx', async (operation) => {
      mockFetch.mockResolvedValue({ ok: false, status: 503 });

      await expect(operation.run(client)).rejects.toMatchObject({
        statusCode: 503,
      });
      expect(mockFetch).toHaveBeenCalledTimes(operation.attempts);
    });

    describe('when the response body never finishes', () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it.each([
        { operation: operations[0], attempts: 1 },
        { operation: operations[4], attempts: 1 },
        { operation: operations[7], attempts: 3 },
      ])(
        '$operation.name times out after $attempts attempts',
        async ({ operation, attempts }) => {
          const target = await clientFor(operation);
          // Like fetch, the signal also aborts a body that is still being read.
          mockFetch.mockImplementation(
            async (_url: string, { signal }: { signal: AbortSignal }) =>
              new Response(
                new ReadableStream({
                  start(controller) {
                    signal.addEventListener('abort', () =>
                      controller.error(signal.reason),
                    );
                  },
                }),
              ),
          );
          const failed = vi.fn();
          operation.run(target).catch(failed);

          await vi.advanceTimersByTimeAsync(20_000);

          expect(failed).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'AbortError' }),
          );
          expect(mockFetch).toHaveBeenCalledTimes(attempts);
        },
      );
    });

    it('does not ask again for a body that is not JSON', async () => {
      mockFetch.mockImplementation(async () => new Response('<html>'));

      await expect(operations[7].run(client)).rejects.toThrow(SyntaxError);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });
});
