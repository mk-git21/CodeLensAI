---
name: codelens-review
description: 用户明确要求 CodeLens AI 协同审查时使用。在写代码前记录工作区基线，完成后交接本次实际修改的原因和验证结果。
---

# CodeLens AI 协同审查

先遵守目标仓库的修改授权与协作规则。咨询、只读检查及独立审查请求不创建任务。用户授权修改后，先在目标仓库设置以下 PowerShell 变量。不同命令会话需要重新设置变量。

```powershell
$bridge = '{{BRIDGE}}'
$repo = (Get-Location).Path
```

1. 先运行 `node $bridge status --repo $repo`。已有未结束任务时，仅在能确认是同一任务的情况下沿用它的 `id`。禁止覆盖或取消其他任务。
2. 在第一次写入前运行 `node $bridge start --repo $repo --goal '本次任务目标摘要'`，将目标替换为用户实际要求，保存返回的 `id`。不要传入密钥、个人资料或整段对话。若已经改动过文件，说明无法补录可靠基线，不得伪造起点。
3. 正常执行已授权的修改并验证。对照实际差异，只记录自己改动的文件和逻辑。每条说明都要写仓库相对路径 `path`、函数或类名 `symbol`、面向审查者的简短修改原因 `reason`。同文件不同功能分别说明。可用 `verification` 描述具体检查及结果，未验证请明确说明。不要提交源码或无关内容。
4. 完成时用 UTF-8 向标准输入传入 JSON 数组。将示例中的任务 ID 和说明替换为真实内容。没有可交接的改动时使用空数组。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@"
[
  {"path":"src/example.ts","symbol":"loadData","reason":"修改原因和行为变化","verification":"实际验证结果"}
]
"@ | node $bridge finish --repo $repo --task '任务ID'
```

确认命令返回的任务含 `finishedAt` 后再报告交接成功。若交接失败，说明原因，保留任务及已有代码。仅在用户明确放弃本任务时执行 `node $bridge cancel --repo $repo --task '任务ID'`。取消仅清除进行中任务的审查基线，不还原仓库。
