/* eslint-disable no-magic-numbers, no-restricted-syntax, curly, @typescript-eslint/no-misused-promises, @typescript-eslint/require-await, react-hooks/set-state-in-effect */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';

import {
  AdminApiError,
  AUTH_EXPIRED_EVENT,
  bootstrap,
  createItem,
  deleteImage,
  fetchItems,
  fetchSessions,
  login,
  logout,
  patchItem,
  reorderImage,
  revokeAllSessions,
  revokeSession,
  setVisibility,
  uploadImage,
  type AdminItem,
  type AdminSession,
  type AdminUserSafe,
} from '../../admin/admin-api';
import styles from './AdminPage.module.css';
import {
  dateInput,
  moneyInput,
  parseDate,
  parseMoney,
} from '../../admin/form-values';
import { formatMoney } from '../../utils/format-money';

const DEFAULT_ITEM_FORM = {
  name: '',
  description: '',
  amountMinor: 0,
  currency: 'RUB' as const,
  paintedAt: Math.floor(Date.now() / 1000),
  isVisible: false,
};

function errorMessage(error: unknown): string {
  if (error instanceof AdminApiError) {
    if (error.status === 401) return 'Сессия истекла. Войдите снова.';
    if (error.status === 409)
      return 'Данные устарели. Перезагрузите позицию и повторите изменение.';
    if (error.status === 429) return 'Слишком много попыток. Попробуйте позже.';
    if (error.status >= 500) return 'Ошибка сервера. Попробуйте позже.';
  }
  if (error instanceof TypeError) return 'Ошибка сети. Проверьте подключение.';
  return 'Не удалось выполнить операцию.';
}

function LoginScreen({
  onLogin,
}: {
  readonly onLogin: (user: AdminUserSafe) => void;
}): ReactElement {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      onLogin(await login(username, password));
    } catch (caught: unknown) {
      setError(
        caught instanceof AdminApiError && caught.status === 401
          ? 'Неверный логин или пароль'
          : errorMessage(caught),
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className={styles.center}>
      <form className={styles.card} onSubmit={submit}>
        <h1>Администратор</h1>
        <label>
          Username
          <input
            value={username}
            onChange={(event): void => setUsername(event.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label>
          Пароль
          <input
            value={password}
            onChange={(event): void => setPassword(event.target.value)}
            type="password"
            autoComplete="current-password"
            required
          />
        </label>
        {error !== '' && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <button
          className={styles.primary}
          disabled={loading}
          aria-busy={loading}
        >
          {loading ? 'Вход…' : 'Войти'}
        </button>
      </form>
    </main>
  );
}

function ItemForm({
  item,
  onSaved,
  onCancel,
}: {
  readonly item: AdminItem | null;
  readonly onSaved: (item: AdminItem) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [form, setForm] = useState(() =>
    item === null
      ? DEFAULT_ITEM_FORM
      : {
          name: item.name,
          description: item.description,
          amountMinor: item.price.amountMinor,
          currency: item.price.currency,
          paintedAt: item.paintedAt,
          isVisible: item.isVisible,
        },
  );
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [price, setPrice] = useState(() => moneyInput(form.amountMinor));
  const [date, setDate] = useState(() => dateInput(form.paintedAt));
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const payload = {
        ...form,
        amountMinor: parseMoney(price),
        paintedAt: parseDate(date),
      };
      const saved =
        item === null
          ? await createItem({ id: `item-${Date.now()}`, ...payload })
          : await patchItem(item.id, item.revision, payload);
      onSaved(saved);
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  }
  return (
    <form className={styles.card} onSubmit={submit}>
      <h2>{item === null ? 'Новая позиция' : 'Редактирование'}</h2>
      <label>
        Название
        <input
          value={form.name}
          onChange={(event): void =>
            setForm({ ...form, name: event.target.value })
          }
          required
        />
      </label>
      <label>
        Описание
        <textarea
          value={form.description}
          onChange={(event): void =>
            setForm({ ...form, description: event.target.value })
          }
          required
        />
      </label>
      <label>
        Цена (₽)
        <input
          type="text"
          inputMode="decimal"
          value={price}
          onChange={(event): void => setPrice(event.target.value)}
          required
        />
      </label>
      <label>
        Дата создания
        <input
          type="date"
          value={date}
          onChange={(event): void => setDate(event.target.value)}
          required
        />
      </label>
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={form.isVisible}
          onChange={(event): void =>
            setForm({ ...form, isVisible: event.target.checked })
          }
        />{' '}
        Видима
      </label>
      {error !== '' && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <button disabled={loading}>
          {loading ? 'Сохранение…' : 'Сохранить'}
        </button>
        <button type="button" onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}

function ImageManager({
  item,
  onChanged,
}: {
  readonly item: AdminItem;
  readonly onChanged: () => Promise<void>;
}): ReactElement {
  const [error, setError] = useState('');
  async function upload(
    event: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    setError('');
    try {
      await uploadImage(item.id, item.revision, file);
      await onChanged();
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    } finally {
      event.target.value = '';
    }
  }
  async function remove(imageId: number): Promise<void> {
    if (!window.confirm('Удалить изображение?')) return;
    try {
      await deleteImage(item.id, imageId, item.revision);
      await onChanged();
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    }
  }
  async function move(imageId: number, ordinal: number): Promise<void> {
    try {
      await reorderImage(item.id, imageId, ordinal, item.revision);
      await onChanged();
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    }
  }
  return (
    <section>
      <h3>Изображения</h3>
      <input type="file" accept="image/webp" onChange={upload} />
      {error !== '' && <p className={styles.error}>{error}</p>}
      <div className={styles.images}>
        {item.images.map((image): ReactElement => (
          <div className={styles.image} key={image.id}>
            <img src={image.url} alt={`${item.name} ${image.ordinal + 1}`} />
            <span>#{image.ordinal}</span>
            <button
              type="button"
              onClick={(): Promise<void> =>
                move(image.id, Math.max(0, image.ordinal - 1))
              }
              disabled={image.ordinal === 0}
            >
              ↑
            </button>
            <button
              type="button"
              onClick={(): Promise<void> => move(image.id, image.ordinal + 1)}
              disabled={image.ordinal === item.images.length - 1}
            >
              ↓
            </button>
            <button
              type="button"
              onClick={(): Promise<void> => remove(image.id)}
            >
              Удалить
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function AdminDashboard({
  user,
  onLogout,
}: {
  readonly user: AdminUserSafe;
  readonly onLogout: () => void;
}): ReactElement {
  const [items, setItems] = useState<readonly AdminItem[]>([]);
  const [sessions, setSessions] = useState<readonly AdminSession[]>([]);
  const [editing, setEditing] = useState<AdminItem | null | undefined>(
    undefined,
  );
  const [selected, setSelected] = useState<AdminItem | null>(null);
  const [error, setError] = useState('');
  async function reload(): Promise<void> {
    try {
      setItems(await fetchItems());
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    }
  }
  useEffect((): void => {
    void reload();
    void fetchSessions()
      .then(setSessions)
      .catch((): void => undefined);
  }, []);
  async function toggle(item: AdminItem): Promise<void> {
    try {
      await setVisibility(item.id, item.revision, !item.isVisible);
      await reload();
    } catch (caught: unknown) {
      setError(errorMessage(caught));
    }
  }
  async function save(item: AdminItem): Promise<void> {
    setItems((current): readonly AdminItem[] =>
      current.some((candidate): boolean => candidate.id === item.id)
        ? current.map((candidate): AdminItem =>
            candidate.id === item.id ? item : candidate,
          )
        : [item, ...current],
    );
    setEditing(undefined);
  }
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <p className={styles.muted}>Администратор</p>
          <h1>{user.username}</h1>
        </div>
        <button
          onClick={(): void => {
            void logout().finally(onLogout);
          }}
        >
          Выйти
        </button>
      </header>
      {error !== '' && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <section className={styles.toolbar}>
        <h2>Каталог</h2>
        <button onClick={(): void => setEditing(null)}>Добавить позицию</button>
      </section>
      {editing !== undefined && (
        <ItemForm
          item={editing}
          onSaved={(item): void => {
            void save(item);
          }}
          onCancel={(): void => setEditing(undefined)}
        />
      )}
      <div className={styles.grid}>
        {items.map((item): ReactElement => (
          <article className={styles.card} key={item.id}>
            <div className={styles.itemHeader}>
              <div>
                <h3>{item.name}</h3>
                <span
                  className={item.isVisible ? styles.visible : styles.hidden}
                >
                  {item.isVisible ? 'Видима' : 'Скрыта'}
                </span>
              </div>
              {item.images[0] !== undefined && (
                <img className={styles.thumb} src={item.images[0].url} alt="" />
              )}
            </div>
            <p>{item.description}</p>
            <p>{formatMoney(item.price)}</p>
            <div className={styles.actions}>
              <button onClick={(): void => setEditing(item)}>Изменить</button>
              <button
                onClick={(): void => {
                  void toggle(item);
                }}
              >
                {item.isVisible ? 'Скрыть' : 'Показать'}
              </button>
              <button onClick={(): void => setSelected(item)}>
                Изображения
              </button>
            </div>
            {selected?.id === item.id && (
              <ImageManager item={item} onChanged={reload} />
            )}
          </article>
        ))}
      </div>
      <section className={styles.card}>
        <h2>Сессии</h2>
        {sessions.map((session): ReactElement => (
          <div className={styles.session} key={session.id}>
            <span>
              {session.current ? 'Текущая' : 'Сессия'} ·{' '}
              {session.userAgent ?? 'Неизвестный клиент'}
            </span>
            {!session.revokedAt && (
              <button
                onClick={(): void => {
                  void revokeSession(session.id)
                    .then((): Promise<readonly AdminSession[]> =>
                      fetchSessions(),
                    )
                    .then(setSessions);
                }}
              >
                Отозвать
              </button>
            )}
          </div>
        ))}
        <button
          className={styles.danger}
          onClick={(): void => {
            if (!window.confirm('Отозвать все остальные сессии?')) return;
            void revokeAllSessions(true)
              .then((): Promise<readonly AdminSession[]> => fetchSessions())
              .then(setSessions);
          }}
        >
          Отозвать остальные
        </button>
      </section>
    </main>
  );
}

export function AdminPage(): ReactElement {
  const [user, setUser] = useState<AdminUserSafe | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const expire = (): void => setUser(null);
    window.addEventListener(AUTH_EXPIRED_EVENT, expire);
    return (): void => window.removeEventListener(AUTH_EXPIRED_EVENT, expire);
  }, []);
  useEffect((): void => {
    void bootstrap()
      .then(setUser)
      .catch((): void => setUser(null))
      .finally((): void => setLoading(false));
  }, []);
  if (loading) return <main className={styles.center}>Загрузка…</main>;
  if (user === null) return <LoginScreen onLogin={setUser} />;
  return <AdminDashboard user={user} onLogout={(): void => setUser(null)} />;
}
