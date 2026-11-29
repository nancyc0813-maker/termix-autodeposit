#!/bin/bash
# TermiX AutoDeposit · Mac 启动脚本
# - 第一次：下载 Mac 版 Node.js 到工具文件夹的 runtime/（不会安装到系统，不影响电脑上其他程序）
# - 之后：在背景启动 app/launcher.mjs（没有终端机窗口挂着）
# - 参数 --boot：开机自动启动时使用（不弹窗口）
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ARG="$1"
cd "$DIR" || exit 1
mkdir -p "$DIR/data" 2>/dev/null
echo "[$(date '+%Y-%m-%d %H:%M:%S')] start-mac.sh ${ARG:-manual}" >> "$DIR/data/launchd.log" 2>/dev/null

dialog() { [ "$ARG" = "--boot" ] && return; /usr/bin/osascript -e 'on run argv' -e 'display dialog (item 1 of argv) buttons {"OK"} default button 1 with title "TermiX"' -e 'end run' "$1" >/dev/null 2>&1; }

# 放在「桌面／文件／下载」里，开机自动启动会被 macOS 隐私保护挡住 → 提醒一次
case "$DIR" in
  "$HOME/Desktop"*|"$HOME/Documents"*|"$HOME/Downloads"*|*"/Library/Mobile Documents/"*|*"/Library/CloudStorage/"*)
    if [ ! -f "$DIR/data/.mac-location-warned" ] && [ "$ARG" != "--boot" ]; then
      mkdir -p "$DIR/data" && touch "$DIR/data/.mac-location-warned"
      dialog "建议把整个工具文件夹移到「个人文件夹」底下（例如 $HOME/TermiX），再从那里双击 Start-TermiX.command。

放在桌面、文件、下载或 iCloud 里，开机自动启动会被 macOS 的隐私保护挡住，而且云盘可能上传钱包登入资料。

Tip: move the whole tool folder to your home folder (e.g. $HOME/TermiX) and start it from there. Inside Desktop / Documents / Downloads / iCloud, macOS blocks the auto-start at login, and cloud sync may upload your wallet session."
    fi ;;
esac

V=22.12.0
case "$(uname -m)" in arm64) NA=arm64 ;; *) NA=x64 ;; esac
RT="$DIR/runtime"; ND="$RT/node-mac"
NODE="$ND/bin/node"
okver() { "$1" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)' 2>/dev/null; }
# 开机启动时 launchd 的 PATH 找不到 Homebrew 等装的 Node → 用手动启动时记下的路径
if [ ! -x "$NODE" ] && [ -f "$DIR/data/.node-path" ]; then
  SAVED="$(cat "$DIR/data/.node-path")"
  [ -x "$SAVED" ] && okver "$SAVED" && NODE="$SAVED"
fi
if [ ! -x "$NODE" ]; then
  # 电脑上已经有够新的 Node.js（22.12 以上）就直接用
  SYS="$(command -v node 2>/dev/null)"
  if [ -n "$SYS" ] && okver "$SYS"; then
    NODE="$SYS"
  else
    [ "$ARG" != "--boot" ] && /usr/bin/osascript -e 'display dialog "第一次启动：正在下载运行环境（约 1 分钟），好了会自动继续，请不要重复点击。

First start: downloading the runtime (about 1 min). It continues by itself — please do not click again." buttons {"OK"} default button 1 with title "TermiX" giving up after 20' >/dev/null 2>&1 &
    mkdir -p "$RT"
    rm -rf "$RT/node-v$V-darwin-$NA" "$RT/node.tgz"
    if /usr/bin/curl -fsSL --retry 3 "https://nodejs.org/dist/v$V/node-v$V-darwin-$NA.tar.gz" -o "$RT/node.tgz" \
       && /usr/bin/tar -xzf "$RT/node.tgz" -C "$RT" && [ -x "$RT/node-v$V-darwin-$NA/bin/node" ]; then
      rm -rf "$ND"; mv "$RT/node-v$V-darwin-$NA" "$ND"; rm -f "$RT/node.tgz"
    else
      rm -f "$RT/node.tgz"
      dialog "下载运行环境失败，请确认网络正常后再双击一次 Start-TermiX.command。

Failed to download the runtime. Check your internet connection and double-click Start-TermiX.command again."
      exit 1
    fi
  fi
fi
mkdir -p "$DIR/data" && echo "$NODE" > "$DIR/data/.node-path"
export PATH="$(dirname "$NODE"):$PATH"
nohup "$NODE" "$DIR/app/launcher.mjs" $ARG >/dev/null 2>&1 &
disown 2>/dev/null
exit 0
