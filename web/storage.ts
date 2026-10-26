/** 本地存储（隐私模式下可能不可用，全部容错） */

export const local = () => localStorage;
export const session = () => sessionStorage;

export const HOST_KEY_PREFIX = 'guandan:host:';

export function storageGet(store: () => Storage, key: string): string | null {
  try {
    return store().getItem(key);
  } catch {
    return null;
  }
}

export function storageSet(store: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) store().removeItem(key);
    else store().setItem(key, value);
  } catch {
    /* 忽略 */
  }
}

const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** 每个标签页一个 playerId（sessionStorage：刷新保留，不同标签页不同，方便一台电脑开 4 个标签测试） */
export function tabPlayerId(): string {
  let id = storageGet(session, 'guandan:pid');
  if (!id) {
    id = randomId();
    storageSet(session, 'guandan:pid', id);
  }
  return id;
}

export const savedName = () => storageGet(session, 'guandan:name') ?? storageGet(local, 'guandan:name') ?? '';

export function saveName(name: string): void {
  storageSet(session, 'guandan:name', name);
  storageSet(local, 'guandan:name', name);
}

export function savedHostedRooms(): string[] {
  const codes: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(HOST_KEY_PREFIX)) codes.push(key.slice(HOST_KEY_PREFIX.length));
    }
  } catch {
    /* 忽略 */
  }
  return codes;
}

export const newRoomCode = () => String(Math.floor(100000 + Math.random() * 900000));
