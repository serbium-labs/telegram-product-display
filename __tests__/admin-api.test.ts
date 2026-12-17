import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdminApiError, fetchItems, login } from '../src/admin/admin-api';

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const EXPECTED_REFRESH_RETRY_CALLS = 4;

function jsonResponse(body: unknown, status = HTTP_OK): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('admin API auth transport', (): void => {
  beforeEach((): void => {
    vi.restoreAllMocks();
  });

  it('stores access token only in memory after login', async (): Promise<void> => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        accessToken: 'access-token',
        admin: {
          id: 1,
          username: 'admin',
          isActive: true,
          createdAt: 1,
          lastLoginAt: 1,
        },
      }),
    );

    await login('admin', 'password');

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/admin/auth/login',
      expect.objectContaining({ credentials: 'include' }),
    );
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('refreshes once after 401 and retries the original request', async (): Promise<void> => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: 'access-token',
          admin: {
            id: 1,
            username: 'admin',
            isActive: true,
            createdAt: 1,
            lastLoginAt: 1,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({}, HTTP_UNAUTHORIZED))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'refreshed-token' }))
      .mockResolvedValueOnce(jsonResponse({ items: [] }));

    await login('admin', 'password');
    await fetchItems();

    expect(fetchMock).toHaveBeenCalledTimes(EXPECTED_REFRESH_RETRY_CALLS);
    expect(fetchMock.mock.calls[2]?.[1]).toEqual(
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    );
  });

  it('returns to an unauthenticated state when refresh fails', async (): Promise<void> => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: 'access-token',
          admin: {
            id: 1,
            username: 'admin',
            isActive: true,
            createdAt: 1,
            lastLoginAt: 1,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({}, HTTP_UNAUTHORIZED))
      .mockResolvedValueOnce(jsonResponse({}, HTTP_UNAUTHORIZED));

    await login('admin', 'password');
    await expect(fetchItems()).rejects.toEqual(
      expect.objectContaining<Partial<AdminApiError>>({
        status: HTTP_UNAUTHORIZED,
      }),
    );
  });
});
