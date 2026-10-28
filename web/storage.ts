import { AVATARS, isAvatar, type AvatarId } from '../src/game/avatars';

/** 本地存储（隐私模式下可能不可用，全部容错） */

export const local = () => localStorage;
export const session = () => sessionStorage;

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

/** 只用字母数字，服务器会校验 playerId 的格式 */
const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** 每个标签页一个 playerId（sessionStorage：刷新保留，不同标签页不同，方便一台电脑开 4 个标签测试） */
export function tabPlayerId(): string {
  let id = storageGet(session, 'guandan:pid');
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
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

/** 选的头像：没选过时随机给一个并记住（玩家在首页和房间里都可以换） */
export function savedAvatar(): AvatarId {
  const saved = storageGet(local, 'guandan:avatar');
  if (isAvatar(saved)) return saved;
  const picked = AVATARS[Math.floor(Math.random() * AVATARS.length)];
  saveAvatar(picked);
  return picked;
}
export const saveAvatar = (id: AvatarId) => storageSet(local, 'guandan:avatar', id);

/** 上次在哪个房间（关掉标签页再打开时，首页提示回去） */
export const lastRoom = () => storageGet(local, 'guandan:lastRoom');
export const saveLastRoom = (code: string | null) => storageSet(local, 'guandan:lastRoom', code);
