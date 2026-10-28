/**
 * 可选的头像：r 开头是写实风，c 开头是卡通风。图画在 web/components/Avatar.tsx，
 * 这里只有编号，服务器据此校验客户端发来的头像。
 */
export const AVATARS = ['r1', 'r2', 'r3', 'r4', 'r5', 'c1', 'c2', 'c3', 'c4', 'c5'] as const;

export type AvatarId = (typeof AVATARS)[number];

export const isAvatar = (v: unknown): v is AvatarId => typeof v === 'string' && (AVATARS as readonly string[]).includes(v);
