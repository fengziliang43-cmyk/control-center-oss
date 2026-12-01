#!/bin/zsh
# 编译 中控台.app：Swift 写的原生窗口壳，网页和服务照旧在工程里，改它们不用重新编译。
# 用法：npm run app，产物在 dist/中控台.app（不进 Git）；自检过再用 npm run app:install 装进「应用程序」。
# 用的是本机 Xcode 自带的 swiftc，不装任何依赖。
# 签名是本机临时签名（ad-hoc）：重新编译后，macOS 可能会再问一次能不能访问「文稿」「桌面」。
# 同时编「中控台数据助手」（mac/AppleData.swift），单独成一个 app，不放进中控台.app 里面：
# macOS 会把装在别的 app 里面的助手当成那个 app 来问权限、查完全磁盘访问（2026-11-03 实测），权限就又落回中控台本体了。
# 它的源码不变，编出来的签名就不变，系统设置里给它的权限就还在；改了 mac/AppleData.swift，要请用户重新给一次「完全磁盘访问」。
set -euo pipefail

root=${0:A:h:h}
app="$root/dist/中控台.app"
helper="$root/dist/中控台数据助手.app"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

rm -rf "$app" "$helper"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$helper/Contents/MacOS"
xcrun swiftc -O -parse-as-library -swift-version 5 -target arm64-apple-macos14.0 \
  -o "$helper/Contents/MacOS/AppleData" "$root/mac/AppleData.swift"
cp "$root/mac/AppleData-Info.plist" "$helper/Contents/Info.plist"
"$helper/Contents/MacOS/AppleData" --selftest
codesign --force --sign - "$helper"
codesign --verify --strict "$helper"
xcrun swiftc -O -parse-as-library -swift-version 5 -target arm64-apple-macos14.0 \
  -o "$app/Contents/MacOS/ControlCenter" "$root/mac/ControlCenter.swift"
cp "$root/mac/Info.plist" "$app/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CCProjectRoot $root" "$app/Contents/Info.plist"
xcrun swift "$root/mac/make-icon.swift" "$tmp/AppIcon.iconset"
iconutil -c icns -o "$app/Contents/Resources/AppIcon.icns" "$tmp/AppIcon.iconset"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
echo "已生成 $app 和 $helper"
