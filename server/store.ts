import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RoomStore } from './rooms';

/** 每个房间存成一个 JSON 文件：<目录>/<房间号>.json */
export class FileStore implements RoomStore {
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  load(): { code: string; json: string }[] {
    return readdirSync(this.dir)
      .filter((f) => /^\d{6}\.json$/.test(f))
      .map((f) => ({ code: f.slice(0, 6), json: readFileSync(join(this.dir, f), 'utf8') }));
  }

  save(code: string, json: string): void {
    // 先写临时文件再改名：写到一半断电也不会留下坏文件
    const file = join(this.dir, `${code}.json`);
    writeFileSync(`${file}.tmp`, json);
    renameSync(`${file}.tmp`, file);
  }

  remove(code: string): void {
    rmSync(join(this.dir, `${code}.json`), { force: true });
  }
}
