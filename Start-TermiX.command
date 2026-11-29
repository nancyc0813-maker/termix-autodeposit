#!/bin/bash
# TermiX AutoDeposit · Mac 版启动（双击这个文件）
cd "$(dirname "$0")" || exit 1
if [ ! -f app/launcher.mjs ] || [ ! -f app/start-mac.sh ]; then
  echo "请先把整个 zip 解压到一个固定的文件夹（建议放在个人文件夹，例如 ~/TermiX），再双击里面的 Start-TermiX.command。"
  echo "Please extract the whole zip to a fixed folder first (e.g. ~/TermiX), then double-click Start-TermiX.command inside it."
  exit 1
fi
/bin/bash app/start-mac.sh "$@"
echo
echo "✅ TermiX AutoDeposit 已在背景启动，控制窗口会自动打开。这个终端机窗口可以直接关闭。"
echo "✅ TermiX AutoDeposit is starting in the background. You can close this Terminal window."
