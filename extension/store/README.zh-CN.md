# 把扩展发布到 Chrome 应用商店

English: [README.md](README.md)（以英文版为准）

Chrome 应用商店后台要填的东西都在这里。上传和提交审核由本人在后台（https://chrome.google.com/webstore/devconsole）用自己的
Google 账号手动完成；这里的东西不会替你登录。

## 安装包

```sh
cd extension
npm ci && npm run build
npm run pack -- --version 0.3.0   # 检查 manifest 写的是 0.3.0，生成 release/loop-now-chrome-0.3.0.zip
```

zip 是去掉开发副本专有东西的 `dist/`：manifest 里的 `key` 和 `loop-now.json`。发新版要先调高 `extension/package.json` 里的
`version`（构建时会抄进 manifest）；商店不收已有的版本号。

## 条目 ID

商店在第一次上传时给条目分配 ID（上传成草稿就行，不用发布）。未打包版本的 ID（`fnfgpeofacpkiafajjiphfgmhfemeaie`）来自
`static/manifest.json` 里的公钥，和商店的不一样。第一次上传之后：

1. 把后台里的条目 ID 填进 `internal/browserhost/browserhost.go` 的 `StoreExtensionID`。这样 Loop Now 的 native messaging
   帮手程序才放商店版扩展进来（`allowed_origins`），设置 › 浏览器 也会链接到商店页面。
2. 带着这个改动发一版 Loop Now，桌面版就会按商店 ID 登记帮手程序。

在那之前，商店版扩展只能用配对码连上。

## 商店页面

文字：[listing.en.md](listing.en.md)（默认语言）和 [listing.zh_CN.md](listing.zh_CN.md)。截图和宣传图在 `screenshots/`，商店图标是
`icon-128.png`；它们怎么做出来的见 [screenshots/README.md](screenshots/README.md)。

## 隐私权规范（Privacy practices）

单一用途、每个权限的理由、远程代码、数据使用的回答，照英文版 [README.md](README.md) 填。要点：

- 扩展不往电脑外发任何东西，只和同一台电脑上的 Loop Now（`127.0.0.1`）说话。
- 数据类别一项都不勾；三项承诺（不卖给第三方、不用于单一用途以外、不用于信用评估）都勾上。
- 隐私政策网址：https://ai-for-anyone.github.io/loop-now/privacy（官网搬到 loop-now.app 后改成 https://loop-now.app/privacy）。

## 发布范围

公开，所有地区，免费。
