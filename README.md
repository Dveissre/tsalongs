# 沮诵（TSALONGS）

一款基于 AI 语义与会意判定的中文单字沙盒合成网页游戏。从「金、木、水、火、土」五行五字出发，共探《通用规范汉字表》8,105 字的全服配方图谱。

## 技术栈

- **前端**：Vite + TypeScript，纯静态构建，部署于 GitHub Pages；进度存于 `localStorage`（支持存档导入/导出）。
- **后端**：Cloudflare Worker + Cloudflare D1（SQLite 全服配方缓存与首发现追踪）+ Cloudflare Turnstile（无感防脚本）+ DeepSeek API。

## 本地开发

需要 Node.js 22 或更高版本。

```powershell
npm install
npm run typecheck
npm test
npm run dev
```

### 同步通规字表（可选，已有生成物随仓库提交）

默认从 `C:\Projects\Python\wordlist` 读取《通用规范汉字表》、拼音与简繁映射：

```powershell
npm run sync:charset
```

### 本地模拟 Worker 与 D1

```powershell
cd worker
Copy-Item .dev.vars.example .dev.vars
npx wrangler d1 execute tsalongs-db --local --file=./migrations/0001_init.sql
npx wrangler dev
```

## 文档

详细产品与架构设计见外部文档目录 `../tsalongs-doc/DESIGN.md`。
