# Marky

Marky 是一个运行在本地电脑上的多窗口所见即所得 Markdown 桌面编辑器，基于 Electron、Vite、TipTap / ProseMirror、CodeMirror 6、KaTeX、Mermaid 和 highlight.js 构建。

这个项目最初是在期末复习期间，为了延续平时习惯的 Markdown 写作手感顺手做出来的。如果你之前用惯了 Typora 的操作方式，又希望在自己电脑上有一个免费、开源、交互习惯相近的本地替代工具用于个人笔记整理，可以直接拉取本仓库自行编译使用。

> **本地独立运行说明**：本仓库仅分享客户端源码供个人在自己的电脑上部署使用。Marky 不包含任何后端服务器、云端存储、账号系统或数据上报，所有 `.md` 文档、图片资源、草稿缓存与偏好设置均完全保存在使用者自己的本地硬盘中，各用各的，作者不托管也不接触任何人的文件。

---

## 主要功能

- **所见即所得与源代码双模式**：支持即时渲染编辑，按 `Ctrl + /` 可随时切换到 CodeMirror 源代码模式；未修改源码切回时不重解析文档。
- **常用 Markdown 扩展语法**：
  - 标题（1～6 级，光标所在标题左侧显示 `H1`～`H6` 提示）、段落、分割线、引用、有序/无序/任务列表
  - 粗体、斜体、删除线、高亮（`==文字==`）、下划线（`<u>`）、按键（`<kbd>`）、上下标（`^上标^`、`~下标~`）、行内代码
  - 支持先敲符号后输入（`====`、`****`、`~~~~`、`^^`、```` `` ````）以及给已有文字左右补全符号
  - `[TOC]` 自动目录块、GFM 表格（支持 `| 列1 | 列2 |` 回车建表及列对齐）、脚注、HTML 原样保留块
- **公式、代码与图表**：
  - KaTeX 行内公式（`$...$`）与独立公式块（`$$` 回车）
  - 代码块带行号、右下角语言切换、右上角一键复制、增量语法高亮
  - 内置分支树结构（`Ctrl + Shift + B` 一键将缩进文本/嵌套列表排成 `├──` / `└──` / `│` 分支树，或输入 ```` ```tree ```` 回车用 `Enter` / `Tab` / `Shift + Tab` 实时自动连线）
  - Mermaid 流程图/时序图等实时渲染
- **文字颜色快捷键**：内置 `Ctrl + Alt + 1/2/3/4`（红/蓝/绿/紫）与 `Ctrl + Alt + 0`（清除颜色），仅在 Marky 窗口内生效，不占用系统全局快捷键，可与行内代码及高亮叠加。
- **图片管理与转发**：支持截图粘贴自动存到本地 `.assets` 目录、拖入本地图片、比例缩放（预设比例 + 拖拽手柄 + 自定义百分比）、以及单击选中后 `Ctrl + C` 复制位图直接粘贴到微信/QQ/Word/PPT。
- **侧边栏大纲与多窗口**：
  - 支持同时打开多个独立窗口、`Ctrl + P` 快速模糊搜索文件、`Ctrl + Shift + T` 恢复关闭的窗口
  - 文件树按自然数字顺序排序（如 `1, 2, 10` 而非 `1, 10, 2`）
  - 大纲默认展开一级标题、自动折叠三级及以下标题，支持全部展开/默认折叠/全部折叠与定位当前章节
- **保存安全与导出**：
  - 支持自动保存（可开关）与手动 `Ctrl + S` 保存，采用临时文件原子写入
  - 外部修改冲突检测（防止静默覆盖）与意外退出本地草稿恢复
  - 支持导出 PDF、便携 HTML（本地图片自动内嵌为 base64）和直接打印

---

## 语法与使用手册

仓库内附带了一份完整的语法与操作说明，涵盖所有 Markdown 语法写法、实时效果与快捷键：

- 仓库内查看：[docs/Marky使用说明.md](docs/Marky使用说明.md)
- 软件内查看：打开 Marky 后点击顶部菜单 **「帮助 → 关于 Marky → 打开使用说明」**，或直接点击 **「帮助 → 使用说明（Markdown 语法手册）」**。

---

## 本地部署与打包（Windows）

### 环境要求

- Windows 10 / 11（64 位）
- [Node.js](https://nodejs.org/) 18 及以上版本（自带 `npm`）

### 1. 克隆项目并安装依赖

```bash
git clone https://github.com/broken-chord/Marky.git
cd Marky
npm install
```

### 2. 直接本地运行（开发 / 试跑）

```bash
npm run build:renderer
npm start
```

### 3. 打包成独立 Windows 桌面程序（`Marky.exe`）

```bash
npm run pack
```

默认打包输出目录为当前用户的 `%LOCALAPPDATA%\Programs\Marky\Marky.exe`。  
如果想指定自己的安装目录（目标文件夹名需为 `Marky`），可以通过环境变量或命令行参数指定：

```powershell
# PowerShell 示例：自定义安装路径
$env:MARKY_INSTALL_DIR = "D:\Apps\Marky"
npm run pack
```

或：

```powershell
npm run build:renderer
node scripts/package-win.mjs --out-dir "D:\Apps\Marky"
```

### 4. 可选：创建快捷方式并注册 `.md` 文件打开方式

打包完成后，可以运行附带的 PowerShell 脚本，为当前用户在桌面和开始菜单创建快捷方式，并将 Marky 注册到 Windows 的 `.md` / `.markdown` 默认应用候选中（仅写入 `HKCU` 当前用户注册表，不修改系统默认哈希）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/register-windows-assoc.ps1 -ExePath "$env:LOCALAPPDATA\Programs\Marky\Marky.exe" -OpenDefaultApps
```

运行后在弹出的 Windows「默认应用」设置页中将 `.md` 选择为 **Marky** 即可。

---

## 本地数据存放位置

每个使用者的本地数据相互独立，默认保存在各自电脑的以下路径：

- **偏好设置、最近文件列表与崩溃恢复草稿**：`%APPDATA%\Marky\`
- **文档内粘贴/拖入的图片**：默认保存在对应 `.md` 文件同级目录下的 `<文档名>.assets\`（未保存的临时文档存于 `%APPDATA%\Marky\temp-assets\`）

---

## 项目目录结构

```text
Marky/
├── assets/                     # 应用图标 (icon.ico / icon.png)
├── docs/
│   └── Marky使用说明.md         # 内置 Markdown 语法与功能使用手册
├── electron/
│   ├── main.cjs                # Electron 主进程（多窗口、菜单、IPC、原子保存、协议、草稿恢复）
│   ├── preload.cjs             # contextBridge 安全预加载接口
│   ├── appMeta.cjs             # 应用元数据与文件类型限制
│   └── migration.cjs           # 配置迁移工具
├── src/
│   ├── main.js                 # 渲染进程入口（大纲、文件树、查找替换、导出、草稿恢复 UI）
│   ├── editor/                 # TipTap 编辑器、CodeMirror 源码模式、各类节点扩展
│   ├── markdown/               # Markdown <-> ProseMirror 双向无损解析与序列化
│   ├── shared/                 # 前后端共享常量
│   └── styles/                 # 主题与界面样式
├── scripts/
│   ├── package-win.mjs         # Windows 独立程序打包脚本
│   ├── embed-icon.mjs          # PE 图标与版本信息写入脚本
│   ├── register-windows-assoc.ps1  # Windows 快捷方式与 .md 关联注册脚本
│   └── test-*.mjs              # 自动化回归测试套件
├── index.html
├── package.json
└── vite.config.mjs
```

---

## 运行自动化测试

```bash
npm test
```

包含以下三组测试：

- `scripts/test-audit-suite.mjs`：Markdown 双向无损往返、安全清洗白名单、原子保存、外部冲突保护、草稿恢复与主进程 IPC 边界测试
- `scripts/test-inputrules.mjs`：各类行内语法触发与防误触规则测试
- `scripts/test-roundtrip.mjs`：公式、彩色文字、表格对齐、任务列表与 Mermaid 解析测试

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
