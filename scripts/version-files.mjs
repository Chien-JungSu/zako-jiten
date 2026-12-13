// App 版本號存在三個地方，必須一致：package.json、src-tauri/tauri.conf.json（App 內顯示的版本）、src-tauri/Cargo.toml。
import { readFileSync } from "node:fs";
export const FILES = {
  "package.json": (s) => JSON.parse(s).version,
  "src-tauri/tauri.conf.json": (s) => JSON.parse(s).version,
  "src-tauri/Cargo.toml": (s) => /^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m.exec(s)?.[1],
};
export const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;
export function versions(root = new URL("..", import.meta.url)) {
  return Object.fromEntries(Object.entries(FILES).map(([f, get]) => [f, get(readFileSync(new URL(f, root), "utf8"))]));
}
