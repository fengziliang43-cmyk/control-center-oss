#!/bin/zsh
# 把编译好的 dist/中控台.app 装进「应用程序」，换掉旧的那份（2026-11-02 用户同意装在这里）；
# 数据助手 dist/中控台数据助手.app 单独装到 ~/Library/Application Support/local.control-center/（不放进中控台.app 里面，原因见 build-mac-app.sh）。
# 用法：npm run app 编译并自检后，再 npm run app:install。中控台正开着时不替换，先按 ⌘Q 退出。
# 是挪过去不是复制，免得 Spotlight 里出现两个中控台。
set -euo pipefail

root=${0:A:h:h}
src="$root/dist/中控台.app"
dest="/Applications/中控台.app"
hsrc="$root/dist/中控台数据助手.app"
hdest="$HOME/Library/Application Support/local.control-center/中控台数据助手.app"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

[[ -d "$src" && -d "$hsrc" ]] || { echo "没找到 $src 或 $hsrc，先运行 npm run app。"; exit 1; }
for app in "$src" "$dest"; do
  if pgrep -f "$app/Contents/MacOS/ControlCenter" >/dev/null; then
    echo "中控台正开着（$app），先按 ⌘Q 退出再装。"
    exit 1
  fi
done
for h in "$hsrc" "$hdest"; do
  if pgrep -f "$h/Contents/MacOS/AppleData" >/dev/null; then
    echo "数据助手正在读数据（$h），过几秒再装。"
    exit 1
  fi
done
"$lsregister" -u "$src" 2>/dev/null || true
rm -rf "$dest"
mv "$src" "$dest"
"$lsregister" -f "$dest"
mkdir -p "${hdest:h}"
"$lsregister" -u "$hsrc" 2>/dev/null || true
rm -rf "$hdest"
mv "$hsrc" "$hdest"
"$lsregister" -f "$hdest"
echo "已装好：$dest；数据助手在 $hdest"
