const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? '/api';
const AUTH_ENDPOINT = `${API_BASE_URL}/v1/admin/auth`;
let accessToken: string | null = null;
let refreshInFlight: Promise<boolean> | null = null;
export const AUTH_EXPIRED_EVENT = 'admin-auth-expired';
const UNAUTHORIZED_STATUS = 401;
const NO_CONTENT_STATUS = 204;

export interface AdminUserSafe {
  readonly id: number;
  readonly username: string;
  readonly isActive: boolean;
  readonly createdAt: number;
  readonly lastLoginAt: number | null;
}

export interface AdminImage {
  readonly id: number;
  readonly ordinal: number;
  readonly url: string;
  readonly mimeType: string;
  readonly byteSize: number;
}

export interface AdminItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly price: { readonly amountMinor: number; readonly currency: 'RUB' };
  readonly paintedAt: number;
  readonly isVisible: boolean;
  readonly revision: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly images: readonly AdminImage[];
}

export interface AdminSession {
  readonly id: string;
  readonly createdAt: number;
  readonly lastUsedAt: number;
  readonly expiresAt: number;
  readonly revokedAt: number | null;
  readonly current: boolean;
  readonly userAgent: string | null;
}

export class AdminApiError extends Error {
  public readonly status: number;
  public constructor(status: number) {
    super('Admin request failed');
    this.name = 'AdminApiError';
    this.status = status;
  }
}

async function refreshAccessToken(): Promise<boolean> {
  if (refreshInFlight !== null) {
    return refreshInFlight;
  }
  refreshInFlight = fetch(`${AUTH_ENDPOINT}/refresh`, {
    method: 'POST',
    credentials: 'include',
  })
    .then(async (response): Promise<boolean> => {
      if (!response.ok) {
        accessToken = null;
        return false;
      }
      const body = (await response.json()) as { accessToken: string };
      accessToken = body.accessToken;
      return true;
    })
    .catch((): boolean => {
      accessToken = null;
      return false;
    })
    .finally((): void => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

async function requestJson<T>(
  endpoint: string,
  init: RequestInit = {},
  canRefresh = true,
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (accessToken !== null) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }
  const response = await fetch(endpoint, {
    ...init,
    headers,
    credentials: 'include',
  });
  if (
    response.status === UNAUTHORIZED_STATUS &&
    canRefresh &&
    (await refreshAccessToken())
  ) {
    return requestJson<T>(endpoint, init, false);
  }
  if (response.status === UNAUTHORIZED_STATUS) {
    accessToken = null;
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  }
  if (!response.ok) {
    throw new AdminApiError(response.status);
  }
  if (response.status === NO_CONTENT_STATUS) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export async function login(
  username: string,
  password: string,
): Promise<AdminUserSafe> {
  const response = await fetch(`${AUTH_ENDPOINT}/login`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok) {
    throw new AdminApiError(response.status);
  }
  const body = (await response.json()) as {
    accessToken: string;
    admin: AdminUserSafe;
  };
  accessToken = body.accessToken;
  return body.admin;
}

export async function bootstrap(): Promise<AdminUserSafe> {
  const response = await requestJson<{ admin: AdminUserSafe }>(
    `${AUTH_ENDPOINT}/me`,
  );
  return response.admin;
}

export async function logout(): Promise<void> {
  await requestJson<void>(
    `${AUTH_ENDPOINT}/logout`,
    { method: 'POST' },
    false,
  ).catch((): void => undefined);
  accessToken = null;
}

export async function fetchItems(): Promise<readonly AdminItem[]> {
  const body = await requestJson<{ items: readonly AdminItem[] }>(
    `${API_BASE_URL}/v1/admin/catalog/items`,
  );
  return body.items;
}

export async function createItem(
  input: Omit<
    AdminItem,
    'revision' | 'createdAt' | 'updatedAt' | 'images' | 'price'
  > & { amountMinor: number; currency: 'RUB' },
): Promise<AdminItem> {
  return requestJson<AdminItem>(`${API_BASE_URL}/v1/admin/catalog/items`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export async function patchItem(
  id: string,
  revision: number,
  patch: Record<string, unknown>,
): Promise<AdminItem> {
  return requestJson<AdminItem>(
    `${API_BASE_URL}/v1/admin/catalog/items/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'If-Match-Revision': String(revision),
      },
      body: JSON.stringify(patch),
    },
  );
}

export async function setVisibility(
  id: string,
  revision: number,
  visible: boolean,
): Promise<void> {
  await requestJson<void>(
    `${API_BASE_URL}/v1/admin/catalog/items/${encodeURIComponent(id)}/${visible ? 'show' : 'hide'}`,
    { method: 'POST', headers: { 'If-Match-Revision': String(revision) } },
  );
}

export async function uploadImage(
  id: string,
  revision: number,
  file: File,
): Promise<void> {
  const body = new FormData();
  body.append('image', file);
  await requestJson(
    `${API_BASE_URL}/v1/admin/catalog/items/${encodeURIComponent(id)}/images`,
    {
      method: 'POST',
      headers: { 'If-Match-Revision': String(revision) },
      body,
    },
  );
}

export async function deleteImage(
  itemId: string,
  imageId: number,
  revision: number,
): Promise<void> {
  await requestJson<void>(
    `${API_BASE_URL}/v1/admin/catalog/items/${encodeURIComponent(itemId)}/images/${imageId}`,
    { method: 'DELETE', headers: { 'If-Match-Revision': String(revision) } },
  );
}

export async function reorderImage(
  itemId: string,
  imageId: number,
  ordinal: number,
  revision: number,
): Promise<void> {
  await requestJson<void>(
    `${API_BASE_URL}/v1/admin/catalog/items/${encodeURIComponent(itemId)}/images/${imageId}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'If-Match-Revision': String(revision),
      },
      body: JSON.stringify({ ordinal }),
    },
  );
}

export async function fetchSessions(): Promise<readonly AdminSession[]> {
  const body = await requestJson<{ sessions: readonly AdminSession[] }>(
    `${AUTH_ENDPOINT}/sessions`,
  );
  return body.sessions;
}

export async function revokeSession(id: string): Promise<void> {
  await requestJson<void>(
    `${AUTH_ENDPOINT}/sessions/${encodeURIComponent(id)}/revoke`,
    { method: 'POST' },
  );
}

export async function revokeAllSessions(keepCurrent: boolean): Promise<void> {
  await requestJson<void>(
    `${AUTH_ENDPOINT}/sessions/revoke-all?keepCurrent=${String(keepCurrent)}`,
    { method: 'POST' },
  );
}
