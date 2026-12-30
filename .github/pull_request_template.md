## 改动摘要 / 为什么

<!-- 用一两句话说明改了什么、解决什么问题；涉及架构边界或数据模型变化请说明原因 -->

## 涉及层级与不变量

<!-- 列出改动的层级（如 `spec/`、`L0`–`L9`、`host/`、`workbench/`、`src/adapters/`）及受影响的契约/不变量；仅文档或配置改动写「无」 -->

## 合并前自查清单

- [ ] 分支与钩子：改动在特性分支提交，未直推 `main`；未绕过 `.githooks/pre-push`（如使用过 `ALLOW_PUSH_MAIN=1` 请在下方写明原因）
- [ ] 架构红线：`pnpm run gate:fast`（Biome + `tsc --noEmit` + `dependency-cruiser` + AST 守卫）与 `pnpm run test:arch` 全绿
- [ ] 核心测试：`pnpm exec vitest run tests/unit tests/adversarial tests/property-dst` 全绿；若改动 `src/` 或 `spec/`，已同步补齐对应测试（满足 `--check-capability-tests`）
- [ ] 文档与 E2E 规范：`node scripts/check-no-lore.ts` 0 违规（无内部黑话，无 `waitForTimeout`）
- [ ] 真实浏览器验收：`pnpm exec playwright test --retries=0` 全绿（0 重试、0 console/page 错误）且 `pnpm exec vite build` 成功
- [ ] CI 双门禁：确认 PR 上的 `gate` 与 `dv-clone-scan` 均已通过

## 验证证据

<!-- 粘贴实际运行的命令与关键输出；未执行的检查必须标注 `unverified` 并说明原因 -->
