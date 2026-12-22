# 开发接手指南

## 1. 环境与入口

唯一源码仓库使用当前 `main`；先查看 `git status`，保留未提交工作。环境为 Node.js 24+、npm 锁定依赖、TypeScript/Vite。Windows 桌面使用 Electron，原生主机使用已有 Zig/C++ 工具链。

在源码仓库内按任务选择命令，不必依次执行。`git describe --tags --match "v*" --long` 可区分最近的版本标签与当前提交；未提交和未跟踪的文件以 `git status -sb` 为准。

```powershell
npm run dev             # 前端开发
npm run music           # 本地音乐服务
npm run build           # 类型检查、前端与离线资源构建，输出 dist/
npm run build:source    # 只构建源码调试界面
npm run desktop -- --check-only # 只检查已有预览输入，不启动窗口、服务或曲库
npm run desktop         # 启动已有桌面源码构建
npm run build:native    # 构建原生音频及 LSP
npm run build:sony      # 构建 Sony x86 桥接
npm run package:windows # 用已准备好的组件生成 Windows x64 Portable ZIP
```

根目录保留 `构建源码验证.cmd` 和 `启动源码验证.cmd`。前者用项目内 Electron 提供的 Node 构建原生主机与界面；只改前端时可使用 `npm run build:source`。后者不构建、不安装、不扫描曲库，缺少输入时直接报错。

仅修改音频主机、且 LSP 与编解码组件已经准备完成时，可用 `node scripts/build-native-audio.mjs --source-preview --host-only` 重建源码预览主机，复用现有依赖及其来源校验；随后运行 `npm run build:source`。此选项不用于准备或更新依赖。主机或音乐服务代码变化后需完整退出并重新启动源码验证窗口，前端刷新不会替换运行中的音频主机。

### 桌面预览

- 预览依赖已准备的本机组件。`--check-only` 检查入口和已有构建来源，不验证实际启动。启动器和桌面进程的日志在 `.tools/source-launch/`。
- 用进程级 `RHINE_APP_HOME`、`MUSIC_DATA_DIR` 指向 `.tools/` 内的独立 profile 和空曲库做隔离检查。源码专用启动器带 `--no-sandbox`，仅用于受信任的本地预览；正式桌面保留 `sandbox: true`。
- 界面变化后重建再刷新；服务、宿主、预加载或原生主机变化后完整重启。来源不匹配时重建对应目标，不清个人缓存、不改权限。

本机组件布局：

| 路径 | 用途 |
| --- | --- |
| `node_modules/` | 项目依赖；TagLib-Wasm 写回需要 Node 24+ |
| `.tools/source-preview-electron/` | 源码调试 Electron |
| `.tools/source-preview-interface/` | 调试界面；同级 manifest 记录来源 |
| `.tools/source-preview-native-audio/` | 调试音频主机、DLL 与来源清单 |
| `.tools/walkman/compiler/` | 已准备的 Zig |
| `.tools/audio-codecs/`、`.tools/lsp-eq/`、`.tools/lsp-plugin/` | 编解码与均衡器构建输入 |
| `.tools/desktop-staging/` | Electron/Python 等运行时准备中间目录 |
| `.tools/build/windows/` | 内部载荷、临时构建文件和构建报告 |
| 工作区 `releases/v<版本>/` | 唯一正式交付目录，只放 Portable ZIP 与校验文件，在 `source/` 外 |

新克隆不携带本机工具和依赖。`prepare-*` 脚本可能下载或安装组件，需事先取得明确授权；普通启动和打包不负责准备环境。

## 2. 代码地图

| 职责 | 入口 |
| --- | --- |
| 应用接线、路由和偏好 | `src/music-app.ts` |
| AUDIO LAB、播放展示及浮层挂载 | `src/music-workspace.ts`、`src/music-workspace*.css` |
| 状态、目录及布局身份 | `src/music-application-state.ts`、`src/music-catalog.ts`、`src/music-view-settings.ts` |
| 搜索、筛选和货架分组 | `src/music-catalog-browser.ts`、`src/music-catalog-filters.ts`、`src/music-catalog-shelves.ts` |
| 曲目顺序、专辑顺序及连续播放策略 | `src/music-playback-order.ts`、`src/music-player.ts` |
| 三维主场景和资源生命周期 | `src/scene.ts`、`src/music-scene-resources.ts`、`src/music-shelf.ts` |
| 场景抗锯齿、共享深度和背景淡出 | `src/music-scene-render-pass.ts`、`src/music-shared-depth-bokeh.ts`、`src/music-array-fade-pass.ts` |
| 布局、镜头、过渡 | `src/music-layout-*.ts`、`src/music-spatial-layout.ts` |
| 盒体、材质、印刷和图集 | `src/case-*.ts`、`src/rhine-album-info.ts`、`src/cover-atlas.ts` |
| 主题、日夜和通用控件 | `src/music-style.ts`、`src/future-appearance-picker.ts`、主题 CSS |
| 音乐库设置和分类 | `src/library-settings-navigation.ts`、`src/genre-rules-editor.ts`、`src/music-genre-rules.mjs` |
| 专辑/歌曲编辑 UI | `src/album-info-editor.ts`、`src/metadata-editor-types.ts` |
| 音乐库、资料来源、标签写回 | `scripts/music-library.mjs`、`scripts/album-info-sources.mjs`、`scripts/music-metadata-editor.mjs`、`scripts/metadata-tag-*.mjs` |
| FTP 与在线库服务 | `scripts/ftp-library.mjs`、`scripts/online-sources.mjs`，由 `scripts/music-server.mjs` 接入 |
| 歌词、EQ、信号 | `src/lyrics-page.ts`、`src/eq-controls.ts`、`src/signal-page.ts` |
| 服务与音频链 | `scripts/music-server.mjs`、`scripts/native-output.mjs`、`scripts/sony-walkman.mjs` |
| 桌面宿主 | `desktop/main.cjs`、`desktop/preload.cjs`、窗口/GPU 模块 |
| 原生音频 | `native/audio-host.cpp` 及其头文件、`native/sony/`、`vendor/audio/` |
| 画质建议 | `src/quality-detection.ts`、`src/quality-benchmark-frame.ts`、`quality-benchmark.html` |

Vite 正式构建入口是 `index.html` 和 `quality-benchmark.html`。后者是产品的合成画质检测页。`scripts/export-records.mjs` 在前端构建前更新可下载档案文本。

## 3. 共享状态和视觉约定

### 目录、筛选与播放顺序

- 主题选择器、偏好恢复和画质检测通过 `music-style.ts` 的注册列表校验，目前只开放 `rhine`（莱茵生命：映像）。旧 `archive` 主题回退到已存的莱茵配色或默认配色；保留独立的 `punk` 盒体、自定义预设和 ARCHIVE 曲库。纯「孤星」仍是独立演示。
- 公共布局值 `shelf/array/grid` 分别显示 ARRAY/MATRIX/GRID；切布局须保留选中项、分组、曲目身份和分页。
- 目录只按 genre/artist/az/decade 之一分架；排序同样四项，与分架互斥但 AZ 例外。`availableMusicSorts` 同时约束浏览、GRID 和设置页入口；冲突项实际隐藏、自动收拢，偏好冲突回退 AZ。旧 none/title/year/added 值只在迁移时接受。AZ 按专辑/曲目标题首字符分架，十年年代沿用专辑年份；无可用标签时保留未知分类。
- 全局 facets 独立于 MusicViewSettings，保存在 MusicApplicationState.catalogFilters 和同名偏好。artists/genres/decades 同维 OR、跨维 AND，order 按首次启用维度排列；候选按其前序维度及当前关键词计数，上游编辑逐级清理失效的后续值。music-catalog-filters 复用合作歌手解析，genreId 和十年口径与目录一致；分组前过滤真实 entry，不把 MATRIX 副本计入结果。变更推进 catalog revision 并重置 GRID 页码，选中项保留仍可见的身份，否则回退首项。无匹配时隐藏旧封面/资料并提供恢复入口，不调用播放或停止。
- `music-catalog-browser` 共用“专辑与歌曲 / 货架定位 / 筛选展示”弹窗。货架名称和 SEARCH 默认打开搜索；`mountSearch` 只挂载一次，切页保留关键词、快捷筛选与滚动。搜索限于可见范围。筛选只改变后续播放范围，不中断当前曲目；定位被隐藏的曲目时提示调整筛选，不自动清空条件。
- `CoverDecodeQueue` 按 URL 合并请求；选中和相邻预取可提升已排队的图集任务。并发上限 6，纯图集最多占 5；最后一个槽离开时撤销尚未开始的纯图集请求。原图只在绘制回调内有效，普通槽直接画入小图，选中和附近才保留最长边 1024 的副本。两者共用留白、等比适配和印刷材质。
- `CoverAtlas` 用 URL 反查仍在等待的槽位，加载占位可共享，缺图/失败占位仍区分标题；不能按共享占位整批替换。失败按 URL 从 2 秒到 60 秒指数退避，按需重试；回填校验 generation、快照身份和当前归属。静态封面与返回动画按租约持有纹理，只能复用已逐出且无人持有的画布。reset/dispose 取消旧请求，清空渲染缓存则保留正在使用的图像。
- `getMusicCatalogShelves(layout)` 为 ARRAY 每类按 20 项分架、MATRIX 每类一个逻辑架，续架只显示分类名；真实 entry key 唯一。左右控件和 SHELF 计数对应物理货架，ARRAY 同类续架逐架经过，各架分别记住选中位置；播放范围仍按完整大分类。架间顺序对应右→左，架内沿纵深连续。MATRIX 在有限可见实例池中对 lane/row 取模，镜头沿相邻 occurrence 连续循环；不在首尾拉回规范坐标。跨布局地址桥按 entry key 与循环周期映射 lane/row，保留显示副本的 cell/occurrence 身份。
- 播放条顺序菜单在 ALBUMS 提供专辑内/专辑间设置，在 TRACKS 提供分类内/分类间设置。`configureArchivePlayback` 接收 catalog 顺序的真实曲目及完整列表元数据；列表分别是专辑与大分类，续架和 MATRIX 副本不构成新的播放列表。自然结束、手动下一曲和 Native 预排共用 `nextPlaybackTrackIndex`；随机先生成分类/专辑内不重复的一轮，再按列表间顺序接续；列表循环只循环当前列表。上下文变化清除旧预排，但不重启在播音频。
- 程序队列可能覆盖整个 ARCHIVE；Player 的只读 queue 与 currentList snapshot 在内容或列表身份变化时才复制，Native bookmark 按队列身份/设置/分类上下文变化写入。旧 bookmark 缺少对应上下文时按当前来源重建；上下文匹配时保留既定轮次。ALBUMS 队列面板保持当前专辑，TRACKS 显示 currentList 的真实分类曲目；队列行跳转只选已有曲目，不重新生成随机轮次。

### AUDIO LAB、播放展示与歌词

- DETAILS 只展示曲目、解码、输出和附加资料。SPECTRUM 提供 FFT 元数据、原始 bin 光标和保持采样。2D/3D/CLASSIC 与 SPECTRUM 共用信号控制器；`mountSurface` 切换挂载点，关闭浮层并暂停不可见的渲染，避免重复请求和动画循环。
- `setSpectrumDemand` 的有效需求同时受页面可见性、播放状态与保持画面约束。默认封面/歌词和 DETAILS 不读取频谱；浏览器分析仪为可拆卸旁路，关闭需求后保留音频直连输出。Native status 显式传递 spectrum 布尔值，内部无参状态查询不启用采样；host 按需开启 PCM tap 与 FFT，2 秒租约防止前端消失后持续采样，重新开启必须收集完整的新窗口。
- 播放展示页以无标题的可聚焦 region 承接路由，沿用播放条封面按钮收起；cover 内部 ID 对应“默认 / Default”。2D/3D 正式展示的主体按原比例缩至七成，并给底部横向律动留出空间；卡片预览保留独立构图。横向分段律动复用 CLASSIC 的平滑 bands 和同一个绘制循环，暂停后归为低亮静态点，不添加专业频谱坐标，也不增加 FFT 或采样请求。
- 歌词播放行与浏览行分别由 activeLineIndex/browseLineIndex 维护；播放条 currentLine() 始终读取实际播放行。中心浏览标记位于滚动容器之外，首末行留白和几何缓存随 ResizeObserver 更新。只由用户手势暂停跟随，松开指针/触点后的最后一次操作启动 5 秒回归；拖后抑制 click。指示播放键沿用 offsetInText 的反向校准，非播放状态直接用 play(...,{position,paused:false}) 恢复，避免原生 seek 重开与 toggle 竞争；换歌、换 surface、隐藏和销毁时清理浏览状态、定时器及监听。
- 歌词设置与展示样式入口独立。`setStreamingPlaceholdersVisible` 只切换爱心与音质占位的显隐，保留槽位。ONLINE 使用共享专辑架；服务层的在线库 API 和资料查询不等于流媒体账号登录。

### 主题、窗口与光照

- 日夜全局共享。莱茵生命：映像提供暖昼/晴昼/深夜；主题切换不重置日夜、盒体、材质或个人预设。
- ARRAY/MATRIX 各保留原主光方向，MATRIX 左侧来光。浏览光场和 MATRIX 焦点固定在选片视窗；布局转换沿现有进度过渡，不追随专辑移动。
- 共享柔光环境预计算；保持原材质、玻璃透射、部件位置、封面深度和遮挡。修改美术源模型时同步导出、资源版本和来源清单。
- 莱茵生命：映像使用现有圆角玻璃控件。新控件优先复用主题规则，展开标题不得误套普通按钮皮肤。
- Windows 使用透明标题栏覆盖层，保留系统窗口按钮，顶部拖动区域独立于唱片场景的比例与缩放；按钮颜色跟随主题和日夜配色。源码预览与便携版使用各自的任务栏身份及 Rhine 图标，预览不修改共享 Electron 运行程序。
- 动画、波动和滚字不因画质预设被关闭。减少动态效果按已有用户设置生效。

### 渲染与资源生命周期

- 主场景的 SMAA 档在硬件支持时对几何与淡出遮罩使用低倍 MSAA；后处理仍用单采样 HalfFloat 目标，SMAA 保持在色调映射和输出转换之前。样本数按 HDR、深度及遮罩格式共同支持的档位选择；不支持时保留 SMAA。几何使用独立 MSAA 目标时，后处理双缓冲不分配深度；关闭 MSAA 或硬件回退时恢复深度。Canvas 只接收全屏输出，不分配深度。景深设置范围为 0–100%，旧配置超过上限时归一化到 100%。
- Canvas 保留 CSS 尺寸和有效像素比；`EffectComposer` 用像素比 1 和 `renderDimensions` 的整数物理尺寸。非整数桌面缩放或触及像素预算时，不能再把 CSS × 像素比的浮点结果直接传给后处理；须核对实际缓冲、几何、全分辨率 AO 和后处理的尺寸及复用状态。
- 透射复用只限 Three r183 的显式多采样路径。全尺寸透射与几何、遮罩共同支持 4× 时，在纯色背景清屏处选择实际绘制目标：沿用本帧未失效的多采样颜色与深度，玻璃仍采样独立的已解算纹理；只有回退才分配备用几何目标。升级 Three 必须复核解算、清屏、渲染列表与异常恢复，不要只改版本判断。
- 新盒体的双面材质只有在背面预绘与最终绘制的裁剪、深度一致时才能声明 `sameBackFaceCoverage`；不透明物体的绘制回调仅在相同姿态下执行一次与两次等价时才能声明 `repeatableDrawHook`。混合玻璃、未声明的上述钩子或缓冲不兼容时保留原绘制通路。
- 动画期间的实例裁剪使用本帧真实矩阵。屏外实例只有沿主光方向扫掠的包围盒（含滤波及偏置余量）不可能触及视锥时才排除；多投影光源保留完整投射列表。AO 与景深在深度尺寸匹配时共用深度；关闭 AO 或降低其分辨率时，景深回退到独立深度渲染。
- 粗盒与逐部件裁剪的临时世界包围盒使用 `MusicAffineBox3`：仿射矩阵按各轴系数符号选择极值角点，沿用 Three 点变换的运算顺序，避免重复变换八个角点；空盒、非仿射或非有限结果走原 `Box3` 路径。几何 bounds、原有安全余量及主视锥/灯光视锥判定保持不变。
- `MusicSSAOPass` 保留采样核、深度重建与非对称视锥偏移。稀疏投影只用于兼容的透视 uniform；5×5 模糊用双线性合并为 9 次读取；支持时只将两张标量中间纹理设为 R16F，不改法线和共享深度。上游 shader 或格式不匹配时回退，销毁时补齐 AO 材质与噪声纹理释放。
- 实例外观由 `prepare` 准备、`write` 写入、`finish` 提交。同一盒体池的部件共享行属性；仅当源属性和槽位顺序均一致时才临时共用紧凑数据。阴影在主视图打包前保留逻辑属性，按独立投影列表绘制并在 `finally` 归还。按存储值比较并合并未上传的脏范围，不能因可见数量减少丢失尾部更新。
- MATRIX 普通浏览时，兼容的原生表面可把回落盒体的当前姿态追加到相应部件的主视图紧凑缓冲。含追加项的缓冲不得和其他部件共用；实际写入后才临时隐藏单体，投影仍使用原单体。贴片、封面、拾取、弹簧和纹理租约不转移。材质或变换不符、额外实例属性、容量不足及非紧凑路径均保留独立绘制。
- 合批要求同一光照控制器、原始材质钩子链、实心 MATRIX 行包装、实际 PBR 参数、纹理对象和实时光学 uniform 一致。不能只比较程序键或材质版本：霜化、插页、颜色均可原地变化。升级 Three 或扩展材质时同步核对 `sameFinish` 和 `sameCaseOptics`；`node --test tests/music-return-draws.test.mjs` 可无窗口验证回退与异常恢复。
- 货架按最后一个有效槽截断绘制和上传。部署完成且槽位、环境与尺寸都相同才跳过架体更新；换样式、隐藏或部署变化使复用失效。字体加载独立刷新行号。盒体运动、整架飞行变换和投影不依赖这项复用。
- ARRAY 的 4×4 Bayer 测试按同一像素网格作用于盒体颜色、深度和投影。只有低于首个阈值且留有舍入余量的整行才从绘制列表排除；逻辑位置、命中测试和飞行起点仍保留。所有实际绘制实例均为实心且无穿地过渡时才跳过行淡出 `discard`，法线和深度覆盖仍按全场判断，接触阴影有独立透明度。
- 混合覆盖时，Three r183 的 4× MSAA 路径可对玻璃和大面板逐批预写深度，再按相同覆盖测试只给等深片元着色。预写必须匹配本次绘制的几何与面方向，不能跨越玻璃背面、折射采样或颜色批次。`shadingOnly` 比 `sameBackFaceCoverage` 要求更强：相对普通材质只允许改变着色，不得改变位置、深度或覆盖。自定义裁剪、位移、混合或未知钩子走原路径。
- ARRAY 正向浏览且材质兼容时，利用不透明场景的半浮点 alpha 暂存各样本的行色权重。透明贴花和独立玻璃补写覆盖，保留 RGB 与深度；在几何通道内提取成独立的单采样遮罩，并在后处理前恢复不透明 alpha。不跨通道持有 Three 的透射目标。检查、旋转、出入场、编辑变换和不兼容材质保留独立遮罩绘制。材质缓存键区分 MATRIX、实心架与渐隐架，所有变体保留共同的 uniform 绑定。
- MATRIX 的选择波只在同一帧、同一脉冲内复用对称采样，缓存键为整列与半行距离。超出普通可见池、非格点和独立延迟脉冲照常求值；不能用它跨帧复用动画结果。
- `warmup` 在首个动画帧前编译并离屏绘制实例、阴影和后处理变体，提前创建实际使用的紧凑缓冲；屏幕输出变体只编译、不绘制 Canvas。临时 count、显隐、裁剪、Render Target 和渲染状态在同步 `finally` 中恢复，异步编译期间不保持临时场景状态。
- 几何预编译与实际绘制须使用同一线性离屏目标类型、灯光开关和阴影类型。Three r183 在首次绘制时将旧的 PCFSoft 改成 PCF，因此从初始化起就用 PCF。支持并行编译时，先提交实心架与 MATRIX 的程序，再编译渐隐架；真正输出到屏幕的材质仍按 Canvas 单独编译。目标、材质变体和灯光显隐在同步调用返回时恢复，不能把临时状态跨到异步等待期间。
- 可编辑盒体按 `surfaceProgram` 的实际着色分支区分窗口光照程序，不按零件名称重复编译。新增专属着色时同步扩展该分类。选中与阵列、金边、光学特性和行覆盖仍分别参与程序键；复用的是程序，不是材质实例或 uniform 值。
- 选中标签的高分辨率驻留缓存只回收已逐出且没有在用租约的同尺寸 CanvasTexture，保留采样设置与 GPU 存储；缓存清空或销毁仍释放纹理，不能将仍由返回动画引用的快照拿来重画。货架编号只在像素输入变化时重绘，字体加载使缓存失效，位置、部署与透明度继续独立更新。
- 盒体编号纸纹保留完整 CPU 图集和原 UV；首次上传、外部版本变化或不兼容的采样设置走完整上传，后续将变动 tile 无缩放打包到复用暂存纹理，再由 GPU 复制到原图集坐标。离屏目标内更新保留连续同行 DOM 复制路径，避免破坏调用方的 Framebuffer 状态。`render-unpack-state` 只镜像五个由 `pixelStorei` 修改的 UNPACK 整数，避免 Three 局部复制路径逐次同步查询；上下文恢复时重新读取，不缓存计时查询或 GPU 状态。
- `render-resource-cache` 统一管理可再生成资源：内存和 IndexedDB 使用全局 LRU 字节预算，几何的二进制数据复用 Three 的加载器恢复为独立可修改缓冲，静态地面/货架贴图共享不可变像素并保留独立采样对象。缓存键包含源码及资产版本、结构和细节，外观组合保存设置清单；筛选条件不复制整套几何或图集。极简盒体保留较快的原变换路径。GPU 纹理别名按 renderer 持有并另设全局预算，不能跨 WebGL 上下文持久化。
- 相邻条目准备按空闲回调每次执行一项，复用已有标签租约和封面解码缓存；新的选择会取消过时准备，输入和原动画照常执行。设置仅提供“清空全部渲染缓存”，作废旧的排队写入与准备并清理生成资源及目录派生缓存；保留曲库、筛选、焦点、导航记忆和设置。正在显示或返回动画仍引用的资源按租约保留，释放后可回收；清理失败要报告，不能清个人数据或重置画质作为替代。
- 正式动画循环使用 `updateForDisplay`：每个 RAF 更新输入、运动和过渡，在位姿计算后、上传前才用零超时 fence 判断双帧队列。满队列时只合并未提交画面，不重复上传封面与纸纹。同步 API 不可用时回退正常绘制，上下文恢复后重建队列。FPS 统计完整绘制提交，不是回调率或显示器呈现率；确定性画面工具使用不限制提交的 `update`。

## 4. 音乐库和编辑规则

音乐库设置分为文件夹、分类与排列、专辑资料、资料来源。切页保留草稿；目录、分类与来源分别显式保存。分类规则只重归类本地索引，不能顺便修改音频标签。

资料源初始队列为 MusicBrainz → Wikipedia → 网易云 → QQ；MusicBrainz 需要有效联系邮箱。用户可添加来源并排序，未指定的专辑继承全局队列。逐层寻找可用介绍，同源多个结果先采用一个，允许在单专辑编辑里改选。全局更新默认保留手工介绍/来源指定；完全覆盖须显式确认，查询失败不能抹掉原内容，晚到请求不能覆盖更新的手工修改。

专辑介绍和封面保存于本机资料；歌曲标签由用户主动保存后写回文件。多艺人以独立值和顺序保存，首位为分类主唱。保留未知标签；封面按支持情况嵌入或保存为可读的同目录 sidecar。写回须校验并发外部修改，不能盲目覆盖。

## 5. 音频、歌词和数据

音频能力以真实解码、处理与提交格式报告，不推测 DAC 内部格式。未知精度不包装成更高位深；错误不能静默切设备、采样率或关闭处理。LSP 使用官方原生窗口。PCM 与 DSD/DoP 路径分开维护，原生源码和第三方源码/许可不能拆散。

歌词使用每曲 V3 容器，Local/Cloud 分别保存文本与偏移。用户显式选择优先；迟到自动查询不能覆盖新选择。导入只复制歌词，不能改删原文件；本地缺失后的云回退不改变用户偏好或混写偏移。

`scripts/source-preview-paths.mjs` 将开发数据定位到工作区 `music-data-source-preview/`。桌面预览与 `npm run music` 默认共用索引与 LSP 数据，没有跨进程写入锁；禁止同时写入同一份数据，独立服务可用 `MUSIC_DATA_DIR` 隔离。

- `desktop/`：桌面 profile、`preferences.json`。
- `music-data/`：曲库索引、封面与资料缓存。
- profile 旁 `presets/themes/`、`presets/eq/`：主题与 EQ 个人预设。

美术构建的临时输出统一放项目内 `.tools/`；唱片托架使用 `.tools/art-build/theme-blender/`，音频参考摘录使用 `.tools/audio-render/`。档案内容的素材来源索引见 [LORE-SOURCES](LORE-SOURCES.md)。

便携版使用解压目录中的 `data/` 与 `presets/`，不自动迁移源码 profile。`data/config/` 保存偏好与 EQ 库配置，`data/library/` 保存曲库索引、封面/资料缓存和默认歌词缓存，`data/session/`、`data/logs/`、`data/crashes/`、`data/tmp/`、`data/lsp/` 分别保存会话、日志、崩溃转储、临时文件和 LSP 用户数据；`presets/themes/`、`presets/eq/` 保存个人预设。歌词可使用用户指定的缓存目录。删除便携程序目录会同时删除其中的 `data/` 与 `presets/`（设置、索引、缓存和个人预设），请先备份；外部音乐文件不受影响，移除音乐目录或清理源码也不会删除外部原音乐。

## 6. 美术、许可和交付

`art/` 保留模型工程和建模脚本；运行模型在 `public/assets/`，主题图像在 `src/assets/style/`。美术修改的导出操作与来源见 `art/README.md`；字体、音频、模型与第三方组件的权利以根 `NOTICE.md` 和各自许可证为准。

Windows x64 只交付 Portable ZIP。发布前完成 `npm run build` 和必要的原生构建，确认预览界面、Electron、原生音频、`.tools/desktop-staging/resources/app/runtime/python/` 和 `vendor/` 组件均与目标版本匹配。公开分发前另行核对 Sony 等组件的权利及对应源码义务。

1. 唯一入口 `npm run package:windows` 从项目版本确定文件名。目标 ZIP 或 `.sha256` 已存在时拒绝覆盖。
2. `scripts/stage-windows-payload.mjs` 校验组件来源、许可与哈希，在 `.tools/build/windows/<版本>-<时间>/payload/` 准备载荷。`windows/SetExeIcon.cs` 仅修改副本，图标读回通过后生成载荷哈希。
3. `scripts/package-windows.mjs` 校验 x64 程序、运行库、便携路径和空存储目录，更新 `release-manifest.json` 后压缩。不得包含个人曲库、凭据或预设。ZIP 与同名 `.sha256` 写入工作区 `releases/v<版本>/`，`build-report.json` 留在内部构建目录。
4. 在独立 Windows x64 环境将 ZIP 解压到普通可写目录。启动、主题显示、实际音频输出和性能分别验收；打包通过不替代这些检查。更新与备份见 [README](../README.md#Windows-便携版)。不自动上传或发布。
