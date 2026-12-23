# 清华作业清单 (THU-Homework)

面向清华大学**网络学堂**、**荷塘雨课堂**和 **Tyche OJ** 的 Microsoft Edge 浏览器扩展。复用日常 Edge 配置中的登录状态，在后台只读抓取未完成作业并支持自定义排除规则；支持在扩展内直连 Todoist 个人 API Token，也可与 [TodoFly](https://github.com/XXXunlan/TodoFly) 1.5.0+ **一键联动**，自动完成提交页直达插件、本机桥接和项目绑定。

[下载最新版](https://github.com/XXXunlan/THU-Homework/releases/latest) · [安装与使用](#安装与使用) · [一键联动 TodoFly](#todofly-一键联动与插件适配可选) · [排除规则](#排除规则) · [接入 Todoist](#接入-todoist可选) · [开发与测试](#开发与测试) · [GPL-3.0-only](LICENSE)

## 功能概览

- **只读抓取**：使用当前 Edge 会话后台打开临时标签页，通过同源请求读取网络学堂本学期未交作业与荷塘雨课堂未归档班级作业（支持全部待办与学习日志自动回退）。运行时不需要 Node.js 或本地后台服务器。
- **Tyche OJ** 可在扩展内配置外层认证和学生登录，按题核对 AC 状态，并与程序设计基础的学堂作业合并。
- **定时检查与补查**：每天北京时间 08:00 自动检查；如果当天 08:00 之后才打开 Edge 且当日尚无检查记录，会自动补查一次。
- **作业排除规则**：支持按平台、课程名和作业标题过滤不需要关注的通知或报名项，提供「忽略此项」「忽略同系列」「忽略此课」快捷操作与命中预览，并支持规则 JSON 导入导出。
- **可选同步至 Todoist（双途径）**：
  - **扩展内直连 Todoist API（无需 TodoFly）**：输入个人 API Token 即可自动读取账户下的私人项目列表，支持自由选择目标私人项目或一键新建，无需安装本机程序，Windows / macOS / Linux 通用。
  - **Windows 本机程序（复用 [TodoFly](https://github.com/XXXunlan/TodoFly) 授权）**：由本机程序解密 TodoFly 的 DPAPI 授权直连 Todoist API v1，并同步维护提交页直达索引。
  - 两种途径均提供写入前预览逐项核对、去重保护、写入后独立回读校验、可选自动同步及按规则清理未完成任务。
- **与 TodoFly 一键联动与插件适配**：配合 [TodoFly](https://github.com/XXXunlan/TodoFly) 1.5.0+ 使用时，双方分别安装后即可在扩展页（或 TodoFly「设置 › 插件」）一键完成插件安装、本机桥接注册和项目绑定，免敲命令行、免装 .NET SDK；联动后在 TodoFly 任务行与详情页显示直达提交页 / OJ 按钮、隐藏同步作业默认 P3 标识，并支持按 `F5` 或点刷新联动抓取，不在云端任务中写入网址。

## 安装与使用

### 运行环境

- **基础抓取、排除规则与 Todoist API 直连**：Microsoft Edge（Windows / macOS / Linux 均可）。
- **与 TodoFly 一键联动（可选，Windows）**：Windows 11 x64（自带 .NET Framework 4.8）与 [TodoFly](https://github.com/XXXunlan/TodoFly) **1.5.0+**，无需安装 .NET 10 SDK 或手动运行脚本。
- **离线脚本 / 源码编译（可选）**：仅在离线环境手动编译本机程序时需要内置 .NET Framework 4.8；仅从源码自行编译 TodoFly 插件时需要 .NET 10 SDK 与 `TodoFly.Plugins.dll`。

### 加载扩展

1. 从 [GitHub Releases](https://github.com/XXXunlan/THU-Homework/releases/latest) 下载 `THU-Homework-<版本>-Edge.zip` 并解压到本地固定目录（或克隆本仓库；加载后请保留该目录，若日后移动路径，重新加载扩展后再点一次「一键联动 TodoFly」即可自动更新）。
2. 在日常使用的 Edge 配置中打开 `edge://extensions/`，开启**开发人员模式**。
3. 点击**加载解压缩的扩展**，选择目录内的 **`extension`** 文件夹（不要选择外层目录）。
4. 安装后扩展会自动查询一次。点击工具栏上的「清华作业清单」图标可打开清单页。
5. （可选）如果电脑已安装并登录 [TodoFly](https://github.com/XXXunlan/TodoFly) 1.5.0+，直接点击清单页 Todoist 卡片右上角的**「一键联动 TodoFly」**即可完成全部联动配置（详见下文）。

### 日常使用

| 界面元素 / 行为 | 说明 |
| --- | --- |
| 工具栏角标数字 | 去重和排除后的未完成作业数 |
| 工具栏角标 `!` | 至少一个平台读取不完整，或 Todoist 同步存在错误 / 待核对项 |
| 「立即刷新」 | 手动检查学堂和雨课堂，周六按设置同时检查 OJ。勾选自动同步时会在刷新后同步 |
| 「一键联动 TodoFly」 / 「重新联动」 | 唤起 TodoFly 1.5.0+ 联动确认页，自动完成插件与本机桥接安装；连通后状态标签显示 `TodoFly 已连接` |
| 「导出 JSON」 | 将本轮抓取结果保存到浏览器下载目录 |
| 每日定时检查 | 每天北京时间 08:00 运行；错过时在当日首次启动 Edge 时补查一次 |

### 登录态说明

- 扩展直接复用当前 Edge 配置的网页会话，不读取或导出 Cookie，也不访问统一身份认证页表单。
- 如果网络学堂登录已过期，且同一 Edge 配置安装了 **THU Auto Login**，建议开启其「允许网络学堂在后台登录」选项。扩展会等待最多约 65 秒让登录页自行跳转。
- 遇到图形验证码、统一认证失效或荷塘雨课堂会话过期时，请在普通标签页手动登录对应平台，然后回到扩展页点击「立即刷新」。

### Tyche OJ 登录和作业核对（可选）

在清单页打开「OJ 设置」即可完成配置，不需要修改源文件。

1. 外层用户名固定为 **cs**，只填写课程提供的外层密码。可粘贴 OJ 课程链接或填写课程编号。留空时会在当前账号下查找唯一的「程序设计基础」课程。若选修过多门同名课程，请指定编号。
2. 扩展优先使用当前 Edge 中的学生登录状态。可选填个人学生账号和密码，让扩展在会话过期时登录一次。若未配置学生账号，扩展会尝试点击已由 Edge 填好的网站登录表单。遇到验证码或登录受限时，请在 OJ 网页完成验证。
3. 启用「周六随常规刷新自动检查 OJ」后，扩展会在北京时间周六随常规刷新检查 OJ，其余日期展示缓存。配置外层密码后，在 TodoFly 点击刷新或按 F5 会立即检查 OJ，不受星期限制。开启自动同步后，扩展会将本轮结果同步到 Todoist。点「单独检查 OJ」只更新本机清单。
4. 展开「全部核对结果」查看作业、通过题数和未通过题名。程序从课程列表读取作业，分别核对题目和个人评测记录。颜色只反映剩余时间。只有全部题目均通过，才认定整份作业已完成。缺少评测记录的题目算未通过。接口失败时显示核对错误。选拔考试单列排除。
5. 程序设计基础的课程名、作业标题与截止日期能唯一对应时，学堂清单采用 OJ 完成状态。未完成项合并到一条任务，保留两种标识，优先采用 OJ 的截止时间。仅在 OJ 发布的作业也会同步。全 AC 后，扩展会在同步时将唯一匹配的非周期任务标记完成。被排除的任务、缓存和不完整的 OJ 结果不会触发完成操作。

外层密码、学生账号和可用于登录的学生密码摘要保存在当前浏览器配置的扩展本地存储中，未加密。请使用可信设备和网络。扩展不保存学生明文密码，也不把这些凭据写进导出的作业或规则。保留设置时凭据输入框可留空，在「OJ 设置」中可清除凭据。旧版 tyche.local.json 仅用作未配置时的兼容来源，请勿将它打包分发。

OJ 仅提供 HTTP 连接。扩展使用 webRequest 和 webRequestAuthProvider 响应外层认证，仅对指定主机、端口、路径和认证域提交一次，不处理代理认证。学生登录使用站点的正常登录校验流程。

## 排除规则

原始抓取完成后、更新角标和执行 Todoist 同步前，扩展会统一应用本地排除规则（手动刷新、每日 08:00 定时抓取与启动补查共用同一过滤流程）。规则保存在 `chrome.storage.local` 中，修改规则后立即重算清单和角标，无需重新抓取网页。

- **匹配维度**：每条规则可指定来源平台（全部平台 / 网络学堂 / 荷塘雨课堂 / Tyche OJ）、课程名称（支持精确 / 前缀 / 包含 / 正则，默认精确，留空不限课程）以及标题匹配方式（完全匹配 / 前缀匹配 / 包含匹配 / 正则表达式）与匹配内容（留空表示匹配整门课程）。单条规则内多条件需同时满足，命中任意一条已启用规则即排除。
- **快捷操作**：作业列表每项提供「忽略此项」「忽略同系列」「忽略此课」。其中「忽略同系列」会自动识别标题中的日期或序号生成候选规则，并在确认前预览当前清单中的命中结果。
- **可逆与导入导出**：被排除的作业保留在页面底部的折叠区，不计入未完成数与角标，也不参与 Todoist 同步，可随时停用或删除对应规则恢复。规则支持导出为 JSON 以及合并/覆盖导入。
- **默认规则**：新安装时，扩展会排除网络学堂的经济学查卷报名，以及 OJ 标题中标有「不计分」「不计入总分」或「不计入成绩」的作业。升级时只补一次 OJ 规则，保留已有规则。可以在规则区停用、编辑或删除。
- **可选清理已同步任务**：添加规则时可勾选「同时清理 Todoist 中已同步的未完成任务」（默认关闭）。启用后仅删除目标 Todoist 项目中同步标识唯一匹配、非周期且不含其他同步标识的开放任务，并保留已完成任务。

## 接入 Todoist（可选）

扩展支持**两种**连接 Todoist 的途径，可在清单页 Todoist 卡片右上角的**连接方式**弹窗中随时切换。

### 方式一：扩展内直连 Todoist API（无需 TodoFly，推荐独立使用）

无需安装 TodoFly 或运行本机脚本，适合所有平台：

1. 打开 Todoist 的「设置 › 集成 › 开发者」（https://app.todoist.com/app/settings/integrations/developer），复制你的**个人 API Token**。
2. 打开扩展清单页，点击 Todoist 卡片右上角的**连接方式**，选择**直连 Todoist API（无需 TodoFly）**。
3. 粘贴个人 API Token，点击**验证并加载项目**。扩展会自动拉取你账户下的私人项目（自动过滤共享、已归档项目与收件箱，若存在名为「课程作业」的项目会优先选中）。
4. 在下拉框中选择任意目标私人项目，或在下方输入名称点击**新建并选中**一键创建私人项目，最后点击**保存设置**。
5. 如需更换 Token 或清除凭据，再次打开**连接方式**点击**更换 Token**或**断开并清除**即可。

### 方式二：一键联动 TodoFly（Windows 推荐）

如果你在 Windows 上同时使用 [TodoFly](https://github.com/XXXunlan/TodoFly) 1.5.0+，无需手动查找项目 ID 或敲 PowerShell 命令：

1. 先分别安装 **TodoFly 1.5.0+**（运行 `TodoFly-Setup.exe` 并登录 Todoist）和本扩展（在 Edge 加载 `extension/`）。
2. 点击清单页 Todoist 卡片右上角的**一键联动 TodoFly**（也可在 TodoFly「设置 › 插件 › 联动清华作业清单」发起）。
3. TodoFly 会弹出确认页，显示扩展 ID 和目标私人项目（默认自动选中「课程作业」或一键新建；若你继续使用扩展内 API 直连，也可选择仅联动直达提交页和 `F5` 刷新）。
4. 点击**确认联动**，TodoFly 会自动从本仓库最新 Release 下载预编译插件和本机桥接程序 `ThuHomework.exe`，校验 SHA-256 后安装并注册，切回 Edge 即可自动连通（状态变为 `TodoFly 已连接`）。

#### 离线 / 手动安装本机程序（备选）

如果处于离线环境，也可在解压目录或仓库根目录用 PowerShell 执行：

1. 在 Todoist 中准备一个名为 **`课程作业`** 的**私人**项目，记下其项目 ID（若只用直连 API 并只需要提交页直达与 `F5` 联动，可改传 `-BridgeOnly`）。
2. 在同一 Windows 账户下登录 [TodoFly](https://github.com/XXXunlan/TodoFly)（无需保持 TodoFly 窗口常驻，本机程序只读取其加密授权文件）。
3. 运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\native\install.ps1 -ProjectId '<替换为你的私人项目ID>'
```

- 脚本会使用系统自带的 .NET Framework 4.8 C# 编译器编译 `ThuHomework.exe` 至 `%LOCALAPPDATA%\THU-Homework\host\`，按当前 `extension` 目录的绝对路径计算扩展 ID，并注册当前用户的 Edge Native Messaging 清单。
- 使用 Release 里的 `THU-Homework-<版本>-Edge.zip` 时，包内已自带 `native\` 和预编译的 `plugin\thu-homework\`，运行上述命令会直接安装 TodoFly 插件，无需安装 .NET 10 SDK；在源码仓库中运行且未安装 .NET 10 SDK 时，可通过 `-PrebuiltPluginDir` 指定解压后的预编译插件目录。
- 本机已安装过、仅更新代码重新编译时可省略 `-ProjectId`；如果暂不需要安装 TodoFly 插件，可加上 `-SkipPlugin`。
- 随后回到 `edge://extensions/` 重新加载本扩展，并允许扩展与本机应用通信。扩展默认采用本机程序模式，若此前切换过直连模式，可在**连接方式**中切回**Windows 本机程序（通过 TodoFly 授权）**。

### 预览与同步

无论采用哪种连接方式，同步操作流程完全一致：

1. 打开扩展结果页，点击**预览同步**，可展开**逐项核对**查看计划新增、更新、全 AC 标记完成、一致、已完成及待核对的条目。
2. 核对无误后点击**确认同步**写入本轮变更。
3. 需要无人值守同步时，勾选**每次刷新后自动同步（含每天 08:00）**，从下次刷新起生效；取消勾选后仍会按时在本地抓取。切换连接方式或更换目标项目时，会自动暂停自动同步并清空旧预览，需重新预览确认。

### 同步规则与安全边界

- **令牌隔离**：
  - **API 直连模式**：个人 API Token 仅保存在当前 Edge 配置的扩展私有存储中（`TRUSTED_CONTEXTS`，普通网页与内容脚本无法读取；页面仅显示末 4 位掩码，报错信息与导出文件均不含 Token），且仅向 `https://api.todoist.com/api/v1/` 发送请求（禁止重定向、不携带 Cookie），不会读取 TodoFly 文件。
  - **本机程序模式**：只有本机程序通过当前 Windows 用户的 DPAPI 解密 `%LOCALAPPDATA%\TodoFly\account.dat`，同样直连 `https://api.todoist.com/api/v1/` 且禁止重定向，令牌不会传递给扩展。
- **任务格式**：写入 Todoist 的标题为 `课程名｜原题名`，优先级为 `P3`；备注保留来源、北京时间截止和同步标识（`wl:<作业ID>`、`yk:<班级ID>:<原题名>`、`oj:<作业ID>`），不写入网页链接以保持移动端整洁。
- **去重与保守更新**：仅同步状态为 `ok` 的完整平台结果，且拒绝同步超过 1 小时的旧抓取结果；目标项目必须为非共享、未归档的私人项目。写入前先分页核对进行中与已完成任务；同步程序只对唯一匹配的开放任务校正 P3、已知截止及对应备注，保留手写说明。全 AC 时优先按 OJ 标识或关联的学堂标识匹配。仅带学堂标识的旧程设任务，还可按唯一对应的规范化课名、题名和相同的北京时间截止匹配。不会重开已完成任务。
- **写入回读**：每次新建、修改、完成或清理后都会独立 `GET` 回读校验，遇到重复或冲突标记为「待核对」并跳过。

### 命令行复查（本机程序模式可选）

扩展导出 JSON 后，也可以在 PowerShell 中直接调用本机程序核对或同步：

```powershell
$app = "$env:LOCALAPPDATA\THU-Homework\host\ThuHomework.exe"
$file = '<导出 JSON 文件的完整路径>'

# 预览计划
$plan = & $app --preview $file | ConvertFrom-Json
$plan | Select-Object create,update,close,same,completed,review,skipped,error
$plan.rows | Format-Table action,name,deadline

# 核对无误后按预览指纹执行同步
& $app --sync $file $plan.fingerprint
```

## TodoFly 一键联动与插件适配（可选）

### 方式 A：一键联动（推荐，TodoFly 1.5.0+ 与本扩展 0.7.0+）

分别安装 **TodoFly**（运行 `TodoFly-Setup.exe`）和 **THU-Homework**（在 Edge 加载 `extension/`）后，无需查 Todoist 项目 ID、无需装 .NET SDK、也无需手动敲命令，可以从任意一侧发起联动：

- **从 Edge 扩展发起**：在清华作业清单页右上角（或「连接方式 › Windows 本机程序」弹窗内）点击 **「一键联动 TodoFly」**。扩展通过 `todofly://link?ext=<32位扩展ID>` 唤起 TodoFly 确认页并自动填入当前扩展 ID。
- **从 TodoFly 发起**：打开 TodoFly「设置 › 插件 › 联动清华作业清单 (Edge 扩展)…」，点击「选择扩展目录…」选中解压目录或 `extension` 文件夹（自动计算扩展 ID），也可直接粘贴扩展 ID。

在 TodoFly 确认页中选择联动模式并点击**「确认联动」**：

1. **绑定私人项目「课程作业」（默认，复用 TodoFly 授权）**：TodoFly 会自动查找账户下未共享、未归档的私人项目「课程作业」；如尚未创建则自动新建并写入本机配置。
2. **仅启用直达提交页和 F5 刷新（保持扩展内 API 直连）**：不修改或新建 Todoist 项目，仅安装插件与本机桥接以提供提交页直达索引和刷新联动。

确认后 TodoFly 会从本仓库最新 GitHub Release 下载 `TodoFly-Plugin-ThuHomework-*.zip` 和便携式 `ThuHomework-Host-*.zip`（仅限 HTTPS 与 GitHub 官方域名），严格核对 `SHA256SUMS.txt` 的 SHA-256 摘要后写入当前用户目录并注册 `HKCU` Edge Native Messaging；切回 Edge 页面时扩展会自动重连桥接，顶部状态切换为 `TodoFly 已连接`，通常无需手动重新加载扩展。

> **安全边界**：`todofly://link?ext=<32位a-pID>` 不接受任意网址、路径、项目 ID 或命令；每次联动都必须由用户在 TodoFly 确认页点击确认，不会静默下载或修改注册表，也不执行下载包中的任何脚本。

### 方式 B：离线 / 手动脚本安装（备选）

如果处于离线环境，可直接使用发布包中的安装脚本：

- 运行 `powershell -ExecutionPolicy Bypass -File .\native\install.ps1 -ProjectId '<你的私人项目ID>'`（若只需桥接和直达索引可传 `-BridgeOnly`）：编译/部署 `ThuHomework.exe`，并自动安装内置的预编译插件 `plugin\thu-homework\`（无需 .NET 10 SDK）；在源码仓库中检测到 `TodoFly.Plugins.dll` 和 .NET 10 SDK 时则自动从源码编译。
- 单独安装或卸载 TodoFly 插件（无需配置 `-ProjectId`）：

```powershell
# 在 Edge 整合包或源码包根目录执行
powershell -ExecutionPolicy Bypass -File .\plugin\install.ps1

# 或在独立插件包 TodoFly-Plugin-ThuHomework-<版本>.zip 解压目录执行
powershell -ExecutionPolicy Bypass -File .\install.ps1

# 卸载本机 TodoFly 插件
powershell -ExecutionPolicy Bypass -File .\plugin\install.ps1 -Uninstall
```

> 单独安装插件后即可按任务备注中的同步标识识别作业；如需直达具体提交页和在 TodoFly 按 `F5` 联动抓取，请使用上方「一键联动」或运行 `.\native\install.ps1`。

### 联动后的实际效果

- **本机链接索引**：本机程序会将校验通过的课程标识、提交页标识（网络学堂 `xszyid` / 雨课堂 `leaf_id` / Tyche OJ 课程与作业编号）及 Todoist 任务映射用当前 Windows 用户的 DPAPI 加密写入 `%LOCALAPPDATA%\THU-Homework\links.dat`（未开启自动同步或使用 API 直连模式时，只要桥接已连通也会静默更新索引）。
- **界面效果**：在 TodoFly 中，识别出的清华作业默认隐藏 P3 标识，并在任务行右侧显示「去提交」（网络学堂为淡清华紫，雨课堂为蓝色）、在详情页显示直达提交页的按钮（缺少提交页标识时自动回退到课程作业页）。独立或合并的 OJ 作业显示浅灰色「去 OJ」按钮，直接打开题目列表。普通手动任务不受影响，可在 TodoFly「设置 › 插件」中随时开关或卸载。
- **联动刷新**：Edge 运行时，扩展会通过 Native Messaging 建立仅限当前 Windows 用户访问的本机命名管道桥接（不监听网络端口、不弹窗口）。在 TodoFly 点击刷新按钮或按 `F5` 时，会自动先静默唤起本扩展抓取并更新索引/同步 Todoist，随后再拉取最新任务列表；Edge 未运行或关闭插件时自动跳过，不影响正常 Todoist 同步。

## 数据口径与隐私说明

- **只读与最小权限**：每次为需要检查的平台单独新建后台标签页，只在学堂学生首页、雨课堂课程列表和 Tyche 入口运行相应内容脚本，完成后自动关闭未被切到前台的临时页。不下载附件、不获取答案、不提交作业、不改变学习进度。
- **网络学堂口径**：读取当前学期全部课程与未交统计，跳过明确为零的课程，分页拉取未交列表（每页 50 条）。保留逾期正式作业及列表附带的纯文本说明。配置 OJ 后按「Tyche OJ 登录和作业核对」中的规则核对程设作业。
- **荷塘雨课堂口径**：读取「我听的课」中全部未归档班级，按班级 ID 区分同名班。优先查询网页「全部待办」接口并仅保留类型 `6` 的作业；班级无待办入口或接口异常时自动回退至学习日志，检查类型 `19` 作业的作答状态。排除考试、课堂、签到、公告和课件。两个平台均限制单次最多并行查询 4 门课。
- **时间与完整性**：截止时间统一规范化为北京时间（`+08:00`），平台未注明截止时记为 `null` 不推算。导出 JSON 中 `results.learn.status`、`results.rain.status` 和可选的 `results.oj.status` 仅在为 `ok` 时视为完整快照（`partial` 表示部分班级或作业失败，`error` 表示平台读取失败），不会把请求失败或登录过期当作零作业。
- **个人数据**：抓取缓存保存在扩展本地存储，导出的 JSON 含个人课程与作业信息（不含 Todoist Token），请留在本机，切勿提交到公开仓库。

- **OJ 数据**　每次最多并行核对 3 份作业。查看 `results.oj.at` 可确认实际检查时间。已合并的未完成项目在 `results.learn.items` 里保留 `ojKey` 和题目进度。仅在 OJ 出现的未完成作业、全 AC 作业、排除项分别见 `results.oj.items`、`completed`、`excluded`。

## 项目结构

```text
THU-Homework/
├─ extension/    # Edge Manifest V3 扩展（后台抓取、规则引擎、Todoist API 直连客户端、清单与设置页）
├─ native/       # Windows 本机同步程序（C# / .NET Framework 4.8）与安装脚本
├─ plugin/       # TodoFly 1.4.0+ 适配插件（C# / .NET 10）
└─ tests/        # 单元测试、Playwright 隔离 Edge 端到端测试与离线 API 测试
```

## 开发与测试

在 64 位 Windows（需安装 Microsoft Edge、Node.js 22+ 与系统内置 .NET Framework 4.8）中运行：

```powershell
npm ci
npm test
```

> 若 PowerShell 执行策略禁止运行 `npm.ps1`，可使用 `npm.cmd ci`、`npm.cmd test` 或 `node --test tests/*.test.mjs`。

单独验证本机程序与插件构建（仅输出到 `output\build\`，不写入注册表或 `%LOCALAPPDATA%`）：

```powershell
.\native\install.ps1 -BuildOnly -ProjectId demo
```

测试全部使用虚构作业数据和模拟接口，不会读取 TodoFly 授权、不连接真实教务平台或 Todoist 账户，也不要求为日常 Edge 开启远程调试端口。覆盖范围包括：

- 排除规则引擎校验、多条件组合、同系列日期/序号识别与 JSON 导入导出单元测试；
- 扩展内直连 Todoist API v1 的 Token 校验、私人项目分页过滤与新建、80 天分段完成记录、去重、指纹、写入回读、清理与错误脱敏单元测试；
- 隔离 Edge 中使用本地模拟服务器测试 OJ 两层登录、会话恢复、验证码、逐题判定、作业合并及配置清除。
- 北京时间 08:00 调度、当日补查与多入口统一过滤测试；
- Playwright Core 启动隔离无头 Edge 的端到端扩展流程测试（含模拟站点、延迟登录跳转、规则管理与快捷忽略、直连 Todoist API 完整配置与同步清理流程）；
- Windows 本机程序离线模拟 Todoist API v1 的分页、去重、截止比对、预览指纹、写入回读、冲突跳过、任务清理、`links.dat` 联动及 Native Messaging 命名管道刷新桥接测试。

## 常见问题与卸载

- **点击「一键联动 TodoFly」没有反应**：请确认本机已通过 `TodoFly-Setup.exe` 安装 **TodoFly 1.5.0+**（安装器会自动注册 `todofly://` 协议）。也可以直接在 TodoFly「设置 › 插件 › 联动清华作业清单 (Edge 扩展)…」手动选择 `extension` 目录完成联动。
- **本机同步提示连接失败 / 显示「未连上 TodoFly」**：优先在扩展页再点击一次**「一键联动 TodoFly」**重新确认即可自动修正扩展 ID 与注册项（移动了扩展目录时同样适用）。如需手工排查，可检查 `%LOCALAPPDATA%\THU-Homework\host\host.json` 中的路径和 `allowed_origins`，以及注册表 `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\cn.thu.homework.todoist`；或直接在扩展「连接方式」中改用「直连 Todoist API」。
- **Todoist 返回 401 / 403 / 404**：
  - **API 直连模式**：`401` 请点击「连接方式」重新验证或更换个人 API Token；`403` / `404` 请在弹窗中刷新项目列表并确认目标项目为本人未归档的私人项目。
  - **本机程序模式**：`401` 请在 [TodoFly](https://github.com/XXXunlan/TodoFly) 中重新验证登录；`403` 或 `404` 请点击「重新联动」让 TodoFly 重新校验或绑定本人私人项目「课程作业」（离线手动模式可重新传 `-ProjectId` 运行安装脚本）。
- **雨课堂同班改名出现待核对**：雨课堂旧同步标识包含原题名，教师改名后可能被视为新任务，请展开「逐项核对」人工确认。
- **停用与卸载**：关闭扩展即可停止抓取与同步；API 直连模式可在「连接方式」中点击**断开并清除**立即移除本地保存的 Token；如需彻底移除 Windows 本机同步程序，删除注册表项 `HKCU\Software\Microsoft\Edge\NativeMessagingHosts\cn.thu.homework.todoist` 与 `%LOCALAPPDATA%\THU-Homework\` 目录即可（不会删除 TodoFly 授权或云端 Todoist 任务）。TodoFly 插件可在 TodoFly「设置 › 插件」中直接卸载。

## 许可证

Copyright © 2026 Xunlan

本项目采用 [GNU 通用公共许可证第 3 版](LICENSE)（仅限第 3 版，`GPL-3.0-only`）。你可以按许可证条款使用、修改和再分发本软件。本软件不提供担保。

本项目为独立开源工具，与清华大学、学堂在线（雨课堂）及 Doist 无隶属关系。
