/**
 * Library client tests
 * Trace: spec_id: SPEC-auth-001, SPEC-charges-001, SPEC-loan-plan-002
 *        task_id: TASK-009, TASK-061
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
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
      expect(client.isAuthenticated()).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        'https://lib.knue.ac.kr/pyxis-api/api/login',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ loginId: 'testuser', password: 'testpass' }),
        }),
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
      // retry attempt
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

    it('should throw error when not authenticated', async () => {
      client.clearSession();

      await expect(client.getCharges()).rejects.toThrow('Not authenticated');
    });

    it('rejects an incomplete current charge list when completeness is required', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          data: { list: [], totalCount: 1 },
        }),
      });

      await expect(
        client.getCharges({ requireComplete: true }),
      ).rejects.toThrow('Incomplete current charge list');
      await expect(client.getCharges()).resolves.toEqual([]);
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

    it('should retry on transient error and succeed', async () => {
      // login first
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

      // first attempt: 500
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });
      // second attempt: success
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { id: 123, renewCnt: 1, dueDate: '2025-01-29' },
        }),
      });

      const result = await client.renewCharge(123);
      expect(result.data.renewCnt).toBe(1);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });
});
