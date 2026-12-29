# Rhine Music

Windows 桌面音乐播放器，基于 TypeScript、Three.js、Electron 和原生音频主机。

> **本项目仅供学习参考使用。** Rhine Music 是独立爱好者项目，非官方产品。此说明不限制 [MIT 许可](LICENSE) 已授予的权利。第三方组件、素材和商标归各自权利人所有，随源码或便携包提供不代表额外授权。
>
> [版权与许可说明](NOTICE.md) · [权利反馈与下架请求](https://github.com/laxy-vac/Rhine-Music/issues/new)。请注明涉及的版本、文件或下载链接及权利依据，勿公开个人证件或敏感资料。

[GitHub 仓库](https://github.com/laxy-vac/Rhine-Music) · [版本下载](https://github.com/laxy-vac/Rhine-Music/releases) · [问题反馈](https://github.com/laxy-vac/Rhine-Music/issues)

当前主题为 **莱茵生命：映像（Rhine Lab: Reflections）**。STYLE 保留主题选择器，可切换暖昼、晴昼和深夜，也可跟随系统。

## 源码功能

以下说明对应 `main` 的开发版本，不是已发布 ZIP 的功能清单。首次启动默认使用「莱茵生命：映像」、MATRIX 和精细盒体；已有用户沿用保存的偏好。空库可先预览专辑架，也可直接设置音乐目录。

- 本地与 FTP 曲库，支持 ARRAY、MATRIX、GRID 浏览、搜索、分组与排序。
- 可调唱片盒体、材质与部件，日夜配色、画质和窗口设置。
- 专辑介绍、封面和歌曲标签编辑；多歌手、主唱分组、分类规则图形编辑及 JSON 批量管理。
- MusicBrainz、Wikipedia、网易云音乐、QQ 音乐及自定义资料源；全局优先级与单专辑覆盖。
- 本地/云歌词、独立校准、同步歌词与真实音频频谱。
- PCM、DSD、DoP、均衡器、Sony 音效和 LSP 原生均衡器窗口；具体输出能力取决于已准备的组件和设备。

### 播放展示与 AUDIO LAB

点击底部播放条的封面可展开或收起播放展示。展示样式和歌词设置各有独立入口，可选默认（封面与歌词）、2D、3D、CLASSIC。2D／3D 在播放条上方显示横向律动；需要读数时，打开顶部 AUDIO LAB 中的 SPECTRUM。AUDIO LAB 还提供 EQ 和 DETAILS。

DETAILS 按当前曲目、解码信息、输出链路和附加资料分卡呈现，不显示实时频谱。SPECTRUM 使用统一的分析仪表，提供对数频率轴、dBFS 电平轴、采样率、FFT 点数、频率分辨率、峰值、RMS 和光标谱线读数；“保持画面”可冻结当前采样。仅在可见的 SPECTRUM 或 2D／3D／CLASSIC 播放展示需要数据时启用频谱采样，离开这些界面、暂停或隐藏窗口后停止采样与 FFT；音乐播放继续独立运行。

歌词自动跟随当前播放行，也支持鼠标拖动、滚轮和键盘临时浏览。浏览时固定的居中标记显示目标时间，点击标记上的播放键即可从该行开始播放；每行原有时间戳继续保留。最后一次操作结束 5 秒后自动回到正在播放的歌词，也可点击“回到当前行”立即返回。

### 曲库与队列

ARCHIVE 可按流派、艺术家、名称 A–Z 或十年年代分架，分类内可按另外的维度排序；A–Z 可同时用于分架和排序。A–Z 在 ALBUMS 中依据专辑名，在 TRACKS 中依据曲名。冲突排序项自动隐藏，切换分类导致冲突时回退到 A–Z。ARRAY 每架最多 20 项，同类可连续占多架，各架保持同一个分类名称；左右按钮逐架浏览，包括同类续架，SHELF 显示物理货架计数。MATRIX 每类一个逻辑架，在有限可见实例窗口中连续循环接续，首尾取相邻位置。两布局共用真实目录顺序，架间右侧优先，架内沿纵深连续排列。

点击货架名称仍打开原有“搜索专辑与歌曲”，保留搜索框、流派快捷按钮和封面结果列表；同一窗口新增“货架定位”“筛选展示”入口，切换时保留搜索内容与快捷筛选。在“筛选展示”中可按歌手、流派和十年年代多选，全部可选项直接通过滚动条浏览。任一维度都能先选，同维度多选取并集、跨维度取交集；后续候选随前序条件收窄，修改前序条件时会移除失效的后续选择并提示。条件跨主题、布局、ALBUMS/TRACKS 和重载保存，搜索与后续播放范围同步；当前在播歌曲不因被筛掉而中断。ALBUMS 使用专辑歌手标签，TRACKS 使用曲目歌手标签，合作歌手均可匹配；流派、年代沿用专辑资料。无匹配时可一键恢复全部展示。

封面遇到暂时加载或解码失败时保留占位，重新需要显示时按退避间隔重试；成功后更新同封面的货架副本与选中封面，不使用后台持续轮询。

播放顺序共用两层规则：ALBUMS 的列表是当前专辑，TRACKS 的列表是当前大分类（包含同类所有 ARRAY 续架的曲目）。列表内可选顺序播放、列表循环、单曲循环、随机播放；列表间可选顺序或随机。随机曲目一轮内不重复，播完后按列表间设置接到下一张专辑或下一个分类，并保留列表内设置；末个列表后回到第一项继续。列表循环只循环当前列表，单曲循环只重复当前歌曲。MATRIX 的视觉补位不进入数量统计或播放队列。

队列面板在 ALBUMS 中显示当前专辑，在 TRACKS 中显示当前分类的真实曲目。切换排序或显示方式会保留当前歌曲和进度，队列中直接点歌不会重新打乱当前随机轮次。

### 功能边界

- ARCHIVE 管理本地目录与 FTP。WebDAV、SMB 尚未接入。
- ONLINE 共用专辑架界面，流媒体登录仍是预留入口。QQ 音乐和网易云音乐可用于查询专辑资料，不代表已支持账号登录或曲库播放。爱心、流媒体音质、桌面歌词按钮为占位。
- 旧版「仿孤星」已从开发版移除，旧设置自动回到「莱茵生命：映像」。纯「孤星」仍为独立演示。极致画质下 4K 120 FPS 是性能目标，不是已测结果。

## 构建与运行

前端要求 **Node.js 24 或更新版本**。依赖由 `package-lock.json` 锁定。已有环境直接构建；仅在新环境需要安装依赖时使用 `npm ci`。

```powershell
npm run build
```

`npm run dev` 启动前端开发服务；`npm run music` 启动音乐服务。完整桌面及原生音频需另行准备 Electron、音频组件和编译工具，详见 [开发接手指南](docs/DEVELOPMENT.md)。普通构建、源码启动和便携 ZIP 打包不会自动下载这些工具。

已有桌面开发环境可直接使用：

```powershell
npm run build:source
.\启动源码验证.cmd
```

`构建源码验证.cmd` 同时构建原生音频与前端；`启动源码验证.cmd` 只启动已有构建。两者沿用本机 `.tools/source-preview-*` 路径。

源码验证和 `npm run music` 默认共用工作区 `music-data-source-preview/` 中的索引及 LSP 数据；不要同时运行两者修改这份数据。`MUSIC_DATA_DIR` 可显式指定独立服务的数据目录。便携版仍使用自身目录的 `data/` 和 `presets/`。

## Windows 便携版

Windows x64 只提供 **Portable 便携 ZIP**。运行库、播放器和默认用户数据都在解压目录中。

```powershell
npm run package:windows
```

打包入口会复用 `scripts/stage-windows-payload.mjs` 检查 Electron、原生音频、Python/Sony、依赖和来源哈希，然后生成：

- 工作区 `releases/v<版本>/Rhine-Music-v<版本>-Windows-x64-Portable.zip`（在 `source/` 外）
- 与 ZIP 同名的 `.sha256` 校验文件（`Rhine-Music-v<版本>-Windows-x64-Portable.zip.sha256`）
- 构建报告和载荷仅留在源码 `.tools/build/windows/<版本>-<时间>/`，不作为交付入口。

**解压与启动**：把 ZIP 解压到一个新的、普通用户可写的空文件夹（例如 `D:\Apps\Rhine Music`），保持目录完整，双击 `Rhine Music.exe`。ZIP 已预建 `data/config/`、`data/library/lyrics/cache/`、`data/session/`、`data/logs/`、`data/crashes/`、`data/tmp/`、`data/lsp/` 和 `presets/eq/standard/` 等空存储点；首次启动直接使用，缺失时会重新创建。`presets/themes/` 与 `presets/eq/` 保存个人主题和 EQ 预设。详细说明也随 ZIP 放在根目录 `README-Portable.txt`。

**更新**：退出播放器，把新版本 ZIP 解压到另一个新文件夹，再把旧文件夹中的 `data/` 和 `presets/` 复制到新文件夹，启动新版本确认后再处理旧文件夹。不要直接覆盖正在使用的程序目录，避免新旧运行库混用。

**备份与迁移**：完整备份复制整个解压文件夹；轻量备份只复制 `data/` 和 `presets/`。删除整个解压目录会同时删除其中的 `data/` 与 `presets/`（设置、索引、缓存和个人预设），请先备份；音乐文件不在这个文件夹内，删除播放器目录不会删除外部音乐。删除 `data/` 会丢失索引、缓存和设置，删除 `presets/` 会丢失个人预设。迁移到另一台 Windows x64 电脑时复制整个文件夹，或重新解压程序后复制这两个目录。

**目录用途**：`Rhine Music.exe` 是主程序；`resources/app/` 包含界面、桌面宿主、原生音频、Python/Sony 运行库和依赖；`data/config/` 保存偏好和 EQ 库配置；`data/library/` 保存曲库索引、封面/资料缓存和默认歌词缓存；`data/session/`、`data/logs/`、`data/crashes/`、`data/tmp/`、`data/lsp/` 分别保存会话、日志、崩溃转储、临时文件和 LSP 用户数据。默认存储始终在解压目录内，播放器不会回退到 AppData。

## 目录

| 目录 | 内容 |
| --- | --- |
| `src/` | 界面、主题、状态、目录、渲染和交互 |
| `desktop/` | Electron 宿主、窗口、预加载和显卡选择 |
| `scripts/` | 音乐服务、标签写回、构建和 Windows 便携 ZIP |
| `native/`、`vendor/` | 原生音频实现、第三方源码和许可 |
| `art/`、`public/`、`content/` | 美术源文件、运行资源和档案内容 |
| `docs/DEVELOPMENT.md` | 环境、代码地图、数据位置与维护约定 |

直接克隆、不采用 `source/<仓库>` 布局时，交付目录为仓库根的 `releases/`。脚本拒绝覆盖同版本交付。依赖、工具、构建产物、缓存和个人音乐数据不进入 Git。

## Contributors / 贡献分工

本版本通过维护者与 AI 协作开发，代码实现大量使用 OpenAI Codex（GPT）完成。

| 贡献者 | 主要分工 |
| --- | --- |
| [laxy-vac](https://github.com/laxy-vac) | 产品构思与需求、交互与视觉取舍、功能验收、项目维护与发布决策 |
| [OpenAI Codex（GPT）](https://openai.com/codex/) | 协助完成主要代码实现、调试排错、代码整理、构建验证与发布流程 |

上游作者与其他开源项目的贡献及许可见下方署名说明。

## 署名与许可

本项目基于多项开源工作，感谢原作者的代码、设计和维护。直接参考项目包括：

| 项目与作者 | 本项目使用的部分 |
| --- | --- |
| [RhineLabUI — LBEILC](https://github.com/LBEILC/RhineLabUI) | 莱茵生命档案界面、三维场景、动效、模型生成和原始音频编配的基础 |
| [Rhine-Music-Demo — RonaldDeng](https://github.com/RonaldDeng/Rhine-Music-Demo) | 音乐播放器适配、本地曲库、播放服务与音乐界面的基础 |
| [Rhine-Music-AudioEnhanced — gamesding](https://github.com/gamesding/Rhine-Music-AudioEnhanced) | 直接参考的音频增强版本及其版权、署名和资源来源说明 |
| [RhinE / Audio Archive — ericzhang12111-cell 与 Audio Archive authors](https://github.com/ericzhang12111-cell/RhinE) | 主题配色、盒体、货架及地面图像等界面参考与资源 |

运行依赖、音频库、字体与构建工具的作者和许可证见 [NOTICE](NOTICE.md)、各组件随附许可及来源清单；它们不因用于本播放器而改授 MIT。相关来源与适用范围会随源码和发行版保留。

同时感谢以下实际使用的项目：

- 界面与应用运行：[Three.js](https://github.com/mrdoob/three.js)、[Electron](https://github.com/electron/electron)（含 Chromium / Node.js）、[Rolling Number](https://github.com/kitlangton/rolling-number)。
- 音乐资料与标签：[music-metadata](https://github.com/Borewit/music-metadata)、[TagLib-Wasm](https://github.com/CharlesWiltgen/TagLib-Wasm) / [TagLib](https://github.com/taglib/taglib)、[OpenCC-JS](https://github.com/nk2028/opencc-js)、[basic-ftp](https://github.com/patrickjuchli/basic-ftp)、[MessagePack for JavaScript](https://github.com/msgpack/msgpack-javascript)。
- 原生音频：[FFmpeg](https://ffmpeg.org/) / [BtbN 构建](https://github.com/BtbN/FFmpeg-Builds)、[FLAC](https://xiph.org/flac/)、[SoXR](https://sourceforge.net/projects/soxr/)、[LSP Plugins](https://github.com/lsp-plugins) / [CLAP](https://github.com/free-audio/clap)、[iir1](https://github.com/berndporr/iir1)（沿用 Vinnie Falco 的 [DSPFilters](https://github.com/vinniefalco/DSPFilters) 工作）、[r8brain-free-src](https://github.com/avaneev/r8brain-free-src)（含 Takuya Ooura 的 [FFT](https://www.kurims.kyoto-u.ac.jp/~ooura/fft.html)）、[Unicorn](https://github.com/unicorn-engine/unicorn)、[nlohmann/json](https://github.com/nlohmann/json)。
- 字体：[MiSans — 小米](https://hyperos.mi.com/font/)、[Geist Mono — Vercel](https://github.com/vercel/geist-font)。
- 开发与美术工具：[TypeScript](https://github.com/microsoft/TypeScript)、[Vite](https://github.com/vitejs/vite)、[Prettier](https://github.com/prettier/prettier)、[Zig](https://ziglang.org/)、[Blender](https://www.blender.org/)、[Python](https://www.python.org/)、[Sharp](https://github.com/lovell/sharp) 与 [Pillow](https://github.com/python-pillow/Pillow)。

另向《明日方舟》及「莱茵生命：访问」的创作者致谢。Sony、Un4seen、Hi-Res Audio / DSD 等非 MIT 素材、组件和标志的权利归属及使用边界单独列于 NOTICE；不将它们表述为本项目原创或开源授权。

音乐适配与维护：Copyright (c) 2026 RonaldDeng。原版 [RhineLabUI](https://github.com/LBEILC/RhineLabUI)：Copyright (c) 2026 LBEILC。

可授权的应用代码使用 [MIT License](LICENSE)。字体、模型、视觉、音频、Sony 及其他第三方组件保留各自权利，详见 [NOTICE](NOTICE.md)。
