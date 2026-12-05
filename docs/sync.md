# 同步契约（v0.9）

这份文档描述 Marklet 的 WebDAV 同步**实际怎么工作**，以及哪些情况会被刻意拒绝。产品原则仍然是：本地是主副本，云端只是可选的交换点；任何自动化都不能在用户不知情时覆盖掉一边的数据。

## 1. 远端布局

```
<server>/<folder>/
├─ marklet-backup.json          # 主数据：clips + collections
└─ snapshots/
   ├─ 2026-12-04.json
   └─ 2026-12-05.json           # 每天一份，同日同步会覆盖当天文件
```

`folder` 默认 `marklet`。主文件只包含 `app / version / exportedAt / clips / collections`，**不包含**设置、同步状态、密码或快照索引。

## 2. 合并规则

- 卡片和集合都以 `id` 为主键，`updatedAt` 做 last-write-wins。
- 删除是软删除：写 `deletedAt` 墓碑，不物理删行；墓碑同样参与合并，所以删除不会被另一台设备“复活”。
- 超过 30 天的卡片墓碑和集合墓碑会在每次同步前裁掉。裁掉之后两端都不再记得这条记录。
- 主文件内容与合并结果完全一致时跳过上传，只写本地快照和同步历史。

## 3. 同步锁

- 锁名：Web Locks `marklet-sync`，使用 `ifAvailable`。
- 第一个上下文拿到锁后执行；其余触发立即返回 `SyncError('busy')`，不排队、不重复拉取。
- Service Worker 被杀掉时锁自动释放。
- 没有 Web Locks 的测试环境只保留同上下文 `running` 布尔兜底；这个兜底**不跨上下文**。
- 并发失败（`busy`）不写同步历史，避免一次点击产生一串“失败”噪音；网络/鉴权/解析失败会写。

## 4. 凭据

- 设置页输入的 WebDAV 应用密码经 WebCrypto AES-GCM 256 加密后写入 `marklet_sync_password`；salt 在 `marklet_secret_salt`。
- 密钥由 PBKDF2-SHA-256（100,000 次）从「扩展运行时 id + 随机 salt」派生。
- 旧版 `marklet_settings.sync.password` 明文在首次 `getSettings()` 时迁移：先写密文，再从设置对象里删除 `password` 并写回。
- `setSettings()` 永远剥离明文密码；`onSettingsChanged()` 异步解密后再回调。
- 这是**静态加密**：防止密码以明文出现在 storage 导出、DevTools、备份里；不是抗浏览器 profile 被攻破的保险库。能在扩展上下文执行的代码仍可解密。抗本地攻击需要用户口令或系统钥匙串，留给后续版本。

## 5. 同步历史

- 存储键：`marklet_sync_history`，最多 20 条，新的在前。
- 每条包含：`at / ok / error / errorDetail / added / updated / total / pushed / conflicts / snapshotId / snapshotError / durationMs`。
- 成功和失败都记录；`conflicts` 是本次新入队的卡片冲突 + 集合冲突总数。
- 设置页「同步历史」只读展示，不提供清空按钮。

## 6. 快照、恢复与撤销

- 本地快照存在 IndexedDB `snapshots` 表；`SNAPSHOT_LIMIT = 20`，按 `createdAt` 淘汰最旧的。
- 每日快照 id 固定为 `daily-YYYY-MM-DD`；同一天多次同步会更新同一条。checkpoint id 为 `checkpoint-<ts>-<rand>`。
- 每次成功同步都会创建/更新当天快照，并尝试上传到 `snapshots/YYYY-MM-DD.json`。**上传失败只写 `snapshotError`，不会把数据同步判失败。**
- 恢复前先展示 diff：卡片新增/更新/移除/未变、活跃/墓碑数、集合增改删、最多 6 条样例。确认后才写入。
- 恢复顺序：先把当前数据保存为 checkpoint，再用目标快照整体替换 `clips` 与 `collections`；写入 `marklet_last_restore = { checkpointId, snapshotId, at }`。
- 撤销只在最近一次恢复后可用：用 checkpoint 回滚并清除 `marklet_last_restore`。
- 当前只恢复**本地 IndexedDB**；快照列表不读取 WebDAV。远端快照用于异地备份，不提供“从云端选一份恢复”的入口。

## 7. 冲突

### 卡片冲突

- 判定：`remote.updatedAt > lastSyncAt && local.updatedAt > lastSyncAt && 内容指纹不同`。
- 本地版本保留；远端版本进 `marklet_sync_conflicts`（上限 50，按 clipId 去重取最新）。
- 设置页可保留本地 / 保留云端 / 都保留；处理后抬 `updatedAt` 并触发同步。

### 集合冲突

- 判定只看用户可编辑内容：`name + deletedAt`；`createdAt` 不参与。
- 存在 `marklet_sync_collection_conflicts`，与卡片冲突分开，上限 50。
- v0.9 只提供「保留本地 / 保留云端」，不提供“都保留”。集合不能像卡片一样复制成两条而不破坏卡片归属。
- 处理后把选中版本写回本地，`updatedAt = Date.now()`，删掉队列条目并同步。

## 8. 失败语义

| 失败点 | 结果 |
| --- | --- |
| 配置不完整 | `SyncError('config')`，不写历史 |
| 主机权限未授予 | `SyncError('permission')`，写失败历史 |
| 网络 / 401 / 404 / 解析失败 | `SyncError('network' / 'http' / 'parse')`，写失败历史 |
| 锁被占用 | `SyncError('busy')`，不写历史 |
| 快照上传失败 | 数据同步仍成功；`snapshotError` 写状态与历史 |
| 快照本地创建失败 | 数据同步仍成功；`snapshotError` 写状态与历史 |

## 9. 非目标

- 不做账号系统、不做 Marklet 中转服务器、不做端到端加密同步。
- 不做远端快照列表/远程恢复。
- 不做集合“都保留”。
- 不做用户口令保险库；当前加密只解决明文落盘。
