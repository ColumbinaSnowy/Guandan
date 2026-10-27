import { defineConfig } from 'vitest/config';

// 单独的测试配置：不加载 vite.config.ts（那里会启动游戏服务器）
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
