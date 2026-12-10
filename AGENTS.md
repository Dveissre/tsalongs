# 沮诵（TSALONGS）项目指导

本文件补充工作区根目录 `AGENTS.md`，记录本仓库的架构约定、命令与开发约束。完整设计文档位于 `../tsalongs-doc/DESIGN.md`。

## 架构概览

- **前端（`src/`）**：Vite + TypeScript，纯静态打包至 `dist/` 部署于 GitHub Pages。
- **共享模块（`shared/`）**：前后端共享协议类型（`shared/protocol.ts`）与《通用规范汉字表》8,105 字校验/简繁归一模块（`shared/tongyong-charset.ts`）。
- **后端（`worker/`）**：Cloudflare Worker + Cloudflare D1（SQLite），代理 DeepSeek API，内置无感 Turnstile 会话令牌、全服已解锁字校验、单 IP 未命中缓存频控、全服每日新合成上限熔断与原子化「全球首次发现」判定。
- **静态词典（`public/data/char-pinyin.json`）**：8,105 字现汉 7 拼音与字级数据，供前端离线拼音检索与详情展示。

## 核心规则不可变约束

1. **严格单字与字表边界**：所有合成结果必须属于《通用规范汉字表》8,105 简体字；单字长度校验一律按 Unicode 码点计数（`Array.from(s).length === 1`），不可用 `s.length === 1`（三级表含扩展区字符如 `𤩽`）。
2. **无序对称与禁返原字**：`normalizePairKey(a, b)` 保证 `A+B === B+A`；合法结果不得等于 `a` 或 `b`；允许 `A+A` 自合。
3. **无 BYOK、防投毒**：绝不接受外部自定义模型结果写入全服 D1；上游 AI 429/5xx/超时等瞬时错误绝不写入 `recipes` 缓存。
4. **纯匿名免登录**：不存储玩家昵称或 PII，客户端 IP 仅加盐哈希后用于窗口频控。

## 常用命令

```powershell
npm run typecheck          # 同时检查前端、共享模块、测试与 Worker 类型
npm test                   # 运行 Vitest 单元测试
npm run build              # 生产构建（不自动重跑 sync:charset）
npm run sync:charset       # 从 C:\Projects\Python\wordlist 重新生成通规字表与拼音字典
npm run seed:probe         # 离线调用 DeepSeek 批测五行 15 组 + 二阶 35 组并输出审校报告
npm run seed:check         # 校验 ../tsalongs-doc/seed-review.json 的字表与拓扑可达性
npm run seed:compile       # 将审校通过的种子编译为 worker/migrations/0002_seed_recipes.sql
```

## 目录索引

- `scripts/sync-charset.mjs`：从通规源表生成 `shared/tongyong-charset.ts` 与 `public/data/char-pinyin.json`。
- `shared/tongyong-charset.ts`：8,105 字集、五行初始字、唯一繁转简映射与规范化工具。
- `shared/protocol.ts`：`/api/session`、`/api/craft`、`/api/stats` 共享契约类型。
- `src/main.ts` / `src/style.css`：前端应用入口与新中式活字视觉样式。
- `src/api/client.ts`：前端 API 客户端（会话令牌自动管理与错误封装）。
- `src/state/storage.ts`：`localStorage` 存档与 JSON 导入/导出校验。
- `worker/wrangler.toml` & `worker/migrations/0001_init.sql`：Worker 配置与 D1 建表迁移。
- `worker/src/index.ts` / `auth.ts` / `deepseek.ts`：Worker 路由、HMAC+Turnstile 鉴权、DeepSeek 多候选判定。
- `tests/`：字表、AI 候选过滤与本地存档单元测试。
