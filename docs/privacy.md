# 隐私说明

Marklet 是本地优先的扩展：没有账号系统，也没有 Marklet 的服务器。默认状态下，它不发起任何网络请求。

## 会保存什么、存在哪

- 你摘录的文字、整页正文、图片链接、批注、标签、集合：存在浏览器本地的 IndexedDB（Dexie）里。
- 设置、同步状态、上次同步时间：存在 `chrome.storage.local`。
- 以上数据都不会离开这台设备，除非你主动导出备份，或开启 WebDAV 同步。

## WebDAV 同步（可选，默认关闭）

- 只有你打开同步并填好服务器后，扩展才会连接**你自己指定的** WebDAV 地址（坚果云、Nextcloud、群晖等）。
- 上传内容是一个 JSON 文件（`marklet-backup.json`），包含你的全部卡片、批注、集合与删除记录；每日快照另存为 `snapshots/YYYY-MM-DD.json`。请把它们当作敏感文件，选择你信任的网盘。
- 账号与应用密码不会写入同步文件，也不会发给第三方。应用密码在本机 `chrome.storage.local` 里以 AES-GCM 256 加密保存，明文只在内存中使用；旧版明文密码会在首次读取设置时自动迁移并删除。
- 加密密钥由扩展运行时 id 与本地随机 salt 派生。它挡的是“密码以明文出现在 storage 导出、DevTools 或备份里”，**不是**浏览器 profile 被攻破后的保险库：能在扩展上下文里执行的代码仍可解密。需要抗本地攻击时，后续版本应改用用户口令或系统钥匙串。
- 同步历史、上次同步详情、快照索引只存在本机 `chrome.storage.local` / IndexedDB，不会上传。
- 关闭同步不会删除云端已有文件；需要清理请在你的网盘里删除。

## 权限用途

| 权限 | 用途 |
| --- | --- |
| `storage` | 保存设置与同步状态 |
| `contextMenus` | 右键菜单：剪藏选区 / 整页 / 图片 |
| `alarms` | 定时同步 |
| 可选主机权限 | 仅在你启用同步时，向 Chrome 申请你所填服务器的访问权 |

扩展不读取与摘录无关的页面内容，不注入广告，不做行为统计，不接入任何分析 SDK。

## 联系

发现问题或有隐私相关疑问，请在仓库开 issue。

---

Marklet stores clips, notes, tags and collections locally (IndexedDB) and settings in `chrome.storage.local`. It sends nothing anywhere unless you enable optional WebDAV sync, in which case a JSON bundle plus daily snapshots go directly to the server you configure. Credentials stay on-device and are encrypted at rest with AES-GCM; the key is derived from the extension runtime id + a local salt, so this is protection against plaintext storage dumps, not against a compromised browser profile. No analytics, no accounts, no Marklet servers.