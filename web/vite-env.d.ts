/// <reference types="vite/client" />

/** 构建时的联机配置，见 web/config.ts */
interface ImportMetaEnv {
  readonly VITE_SIGNAL?: string;
  readonly VITE_ICE?: string;
  readonly VITE_TURN_URL?: string;
  readonly VITE_TURN_USER?: string;
  readonly VITE_TURN_PASS?: string;
}
