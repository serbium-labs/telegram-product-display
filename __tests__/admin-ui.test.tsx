/* eslint-disable no-magic-numbers */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../src/admin/admin-api';
import { AdminPage } from '../src/components/AdminPage/AdminPage';

vi.mock('../src/admin/admin-api', async (original) => ({
  ...(await original<typeof import('../src/admin/admin-api')>()),
  bootstrap: vi.fn(),
  login: vi.fn(),
  fetchItems: vi.fn(),
  fetchSessions: vi.fn(),
  createItem: vi.fn(),
  revokeAllSessions: vi.fn(),
}));
const user = {
  id: 1,
  username: 'test-admin',
  isActive: true,
  createdAt: 1,
  lastLoginAt: null,
};
beforeEach(() => {
  vi.mocked(api.bootstrap).mockResolvedValue(user);
  vi.mocked(api.fetchItems).mockResolvedValue([]);
  vi.mocked(api.fetchSessions).mockResolvedValue([]);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('shows invalid credentials on login', async () => {
  vi.mocked(api.bootstrap).mockRejectedValue(new api.AdminApiError(401));
  vi.mocked(api.login).mockRejectedValue(new api.AdminApiError(401));
  render(<AdminPage />);
  fireEvent.change(await screen.findByLabelText('Username'), {
    target: { value: 'admin' },
  });
  fireEvent.change(screen.getByLabelText('Пароль'), {
    target: { value: 'incorrect-password' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Неверный логин или пароль',
  );
});

it('adds confirmed create result immediately and sends rubles as minor units', async () => {
  vi.mocked(api.createItem).mockImplementation((input) =>
    Promise.resolve({
      ...input,
      price: { amountMinor: input.amountMinor, currency: 'RUB' },
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      images: [],
    }),
  );
  render(<AdminPage />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Добавить позицию' }),
  );
  fireEvent.change(screen.getByLabelText('Название'), {
    target: { value: 'New QA item' },
  });
  fireEvent.change(screen.getByLabelText('Описание'), {
    target: { value: 'QA description' },
  });
  fireEvent.change(screen.getByLabelText('Цена (₽)'), {
    target: { value: '12 345' },
  });
  fireEvent.change(screen.getByLabelText('Дата создания'), {
    target: { value: '2024-01-01' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  expect(
    await screen.findByRole('heading', { name: 'New QA item' }),
  ).toBeInTheDocument();
  expect(api.createItem).toHaveBeenCalledWith(
    expect.objectContaining({ amountMinor: 1234500, paintedAt: 1704067200 }),
  );
});

it('requires confirmation before revoking other sessions', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(<AdminPage />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Отозвать остальные' }),
  );
  expect(confirm).toHaveBeenCalled();
  expect(api.revokeAllSessions).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  vi.mocked(api.revokeAllSessions).mockResolvedValue();
  fireEvent.click(screen.getByRole('button', { name: 'Отозвать остальные' }));
  await waitFor(() => expect(api.revokeAllSessions).toHaveBeenCalledWith(true));
});

it('returns dashboard to login when a protected request and refresh fail', async () => {
  const actual = await vi.importActual<typeof import('../src/admin/admin-api')>(
    '../src/admin/admin-api',
  );
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response('{}', { status: 401 })),
  );
  render(<AdminPage />);
  await screen.findByRole('button', { name: 'Добавить позицию' });
  await expect(actual.fetchItems()).rejects.toBeInstanceOf(api.AdminApiError);
  expect(await screen.findByLabelText('Username')).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(2);
});
