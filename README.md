# 柏宝绘 · 剧情配图助手

在 TauriTavern 或 SillyTavern 的「扩展 → 安装扩展」里填入 [原安装地址](https://github.com/kaelisvespera/ST-BaiBai-Image)。已经安装的用户直接检查更新，保留现有设置和图库。

## 0.3.9-tt.40 更新说明

- 新增 87 条画集特典。QQ圣诞 30 条、海报系列 15 条、大头贴 30 条、2027 双人Q版月历 12 条。四组都可以单独抽取，也可以在「特典词库」暂停参与随机抽签。已经导入过的同 ID 词条保留你的版本。
- 在「设置 → 生图 → 画集特典盲盒 → 外观与音效」开启「盲盒折叠胶囊」。未拆盒时点「折起来」，打开后点「收起」，都能把画集收成带帧数的小礼盒。点礼盒展开，绘制不受影响。默认关闭，普通图片的折叠方式不变。
- 折叠胶囊基于获授权的「柏宝绘 · 可爱盲盒折叠胶囊（v4）」适配。已安装同名酒馆助手脚本的用户，使用内置功能前请先停用旧脚本，以免重复显示。

## 0.3.9-tt.39 更新说明

- 手机打开「渠道」时，NAI 和 ComfyUI 先显示前 12 套出图方案。继续向下滚动会自动加载，也可点「显示更多方案」。方案顺序和当前选择不变。
- 展开「快捷重 Roll 方案」时才加载列表，画师串和精准参考在需要时再加载。已经准备好的分页可直接显示。
- 聊天、写词和生图期间继续暂停其他分页的预加载。

## 0.3.9-tt.38 更新说明

- 角色库和画师串分批显示，长聊天更新时只检查受影响的楼层。连续调整设置会合并保存，搜索请求历史时复用已整理的内容。
- 关闭图库后停止读取后续目录，短时间内重开可接着加载。手机在聊天生成期间会暂缓预加载其他分页。
- 添加或编辑 NAI 接入点时，小屏可以滚动表单，底部「完成」保持可点。电脑上可按 Esc 逐层关闭弹窗。
- 取消写词后忽略迟到的回复，使用预设时保护主聊天内容。删图遇到聊天保存失败会保留原记录，原图删除失败可到图库重试。
- 支持后台处理的设备会在后台打包和解压大型组合备份。

## 0.3.9-tt.37 更新说明

- 「导演模式」和「NAI 思维链」移除独立开关，点右侧「配置」打开编辑窗口。曾关闭的配置会恢复使用，保留原有内容、方案和绑定。
- 手机打开面板后，空闲时逐页准备代码，减少首次切页等待。聊天生成、写词和生图期间暂停预取，关闭面板或切到后台也会停止安排后续预取。
- 图库仍在进入时读取。长聊天先显示读取提示，折叠的角色列表和请求详情等到展开时再显示内容。
- 修复「连接设置」和盲盒分组等标题下沿的白色尖角，统一任务栏和图库工具栏展开后的接缝，保留外框圆角。

## 0.3.9-tt.36 更新说明

- 针对部分手机仍会露出尖角的问题，编辑方案和「画风与质量词」等详情页改为只滚动正文。标题和底部按钮保持固定，窗口四角由同一个外框绘制。
- 同步调整导演模式、NAI 思维链和角色专属参考图窗口，保留原有返回操作。

## 0.3.9-tt.35 更新说明

- 修复「编辑方案」「画风与质量词」等窗口滚动时右侧露出尖角的问题。其他弹窗的标题栏也沿窗口圆角显示。
- 保留详情切换时的背景亮度、原滚动位置和键盘焦点。圆角由样式直接绘制，无需在滚动时运行脚本。

## 0.3.9-tt.34 更新说明

- 「画风与质量词」、Vibe、采样和工作流设置直接在编辑方案窗口内打开，避免背景突然变暗。返回时保留原滚动位置，用键盘操作时焦点也会回到原入口。
- 在弹窗中挑选画师串或编辑导演时，不再叠加全屏暗色遮罩。

## 0.3.9-tt.33 更新说明

- 从编辑方案打开「画风与质量词」、Vibe、采样设置等详情时，子弹窗直接显示，减少闪动。返回后保留原来的滚动位置。
- 多行提示词框按内容调整高度，减少弹窗打开时文字跳位。打开导演、思维链等编辑器时，底层背景保持稳定。

## 0.3.9-tt.32 更新说明

- 编辑出图方案时，模型、采样器和噪声表的单选列表左右对齐。NAI 模型说明单独放在名称下方，窄屏上更容易看清。
- ComfyUI 方案、精准参考、副 API 思考强度和盲盒分类等选项独占一行。导入画师串时，同名处理选项可以随列表滚动。

## 0.3.9-tt.31 更新说明

- 电脑端切换「渠道」「角色管理」等分页和展开折叠区时，内容直接显示。鼠标移到导航上会提前加载对应页面。
- 从其他分页进入图库或关闭后重新打开时，图库从第一排开始显示。图库内切换角色再返回，保留各自的浏览位置。
- 电脑端可以拖动右侧滚动条浏览图片。滚动时，排序和多选工具栏贴在内容区顶部。

## 0.3.9-tt.30 更新说明

- NAI 提示词库已并入「设置 → 提示词 → 导演模式」。标准插画与默认合并。如果你改过默认内容，原先固定标准插画的方案会保留原版配置。
- 「电影镜头」和「成人特化」的配套内容可在「NAI 思维链」中查看、编辑和另存。原有自定义提示词和思维链会成对迁入。
- 打开出图方案的「画面编排」，可固定导演或跟随全局。「NAI 思维链」中的「当前」标记会跟随实际生效的导演。

## 0.3.9-tt.29 更新说明

- NAI 提示词库移到「设置 → 提示词 → 导演模式 → 配置」。点选只切换当前 NAI 方案，其他方案仍可在「画面编排」里单独设置。
- 列表单选沿用出图方案的细圈圆点和渐淡底色。统一请求历史的筛选框、弹窗按钮和勾选框，保留键盘焦点提示。

## 0.3.9-tt.28 更新说明

- 点出图方案旁的铅笔，展开「画面编排」就能选出场角色和方案提示词。NAI 可跟随导演，也可为方案固定提示词。漫画分镜独立处理，切回插画后恢复原选择。
- 「设置 → 生图 → 画集特典盲盒」按触发与生成、特典词库、抽取与去重、生成渠道、外观与音效分组。新增「怼脸特辑 Plus」200 条和「玄门异闻录」60 条，内置词库共 1,870 条。
- 在「设置 → 常规 → 导入与备份」勾选画师串、导演配置、NAI 思维链和特典配置。可以单选、多选或全选，也可以从组合备份中只恢复需要的内容。
- 副 API 渠道、提示词方式可以直接点选。画师串新增搜索入口，角色参考、图库多选和请求历史的操作布局也做了调整。
- 取消「从智绘姬迁移」入口，保留以前导入的内容。修复手机下拉菜单定位及外部生图误用漫画分镜的问题。

## 0.3.9-tt.27 更新说明

- 拖动「出图中」浮球，松手就能记住位置。下次出图、重开面板或刷新页面后，浮球仍在原处。手机和电脑各自记忆。
- 展开任务列表或旋转屏幕时，浮球会临时挪到屏幕内。收起列表、转回原方向后，会回到你选的位置。

## 0.3.9-tt.26 更新说明

- 修复 TT 安卓端多选保存反复回到勾选页的问题。多选后点「保存」，直接选「打包保存」或「逐张保存」，再由 TT 打开系统保存窗口。只选一张时直接保存原图。
- 电脑端保留选文件夹保存。若选择窗口一直没出现，点「停止」再点「保存」，就能改用打包或逐张。连续两次未选到文件夹也会提供这两种方式，保留已勾选的图片。

## 0.3.9-tt.25 更新说明

- 在「图库」点「选择」，勾选图片后点「保存」。全部图片、角色图集和已收藏都能批量保存，单张直接保存。
- 支持选择文件夹时，选一次目录即可保存多张原图。同名文件自动加序号。其他设备可以选择「打包保存」或「逐张保存」。打包一次保存一个 ZIP，解压后即可查看原图。逐张保存时，系统可能会逐次询问，浏览器可能需要允许多文件下载。
- 随时可以停止。未保存的原图会保留勾选，方便重试。浏览器下载请以下载列表为准。

## 0.3.9-tt.24 更新说明

- 在「角色管理」里编辑角色，点「选封面」或「换封面」，可从图库或本机选图。优先显示同名角色的图集，也能从收藏里挑。封面另存为缩略图，换图后立即刷新，保留原图和试画记录。
- 在「设置 → 生图 → 画集特典盲盒 → 随机去重」选择全库不重复、按角色不重复或近期避重。默认沿用近期避重。同一张角色卡的不同聊天共用一轮，每个群聊单独记录。
- 全库和按角色模式会显示本轮进度。手动指定也计入，抽完自动开始下一轮。可以单独重置当前范围，导出词库不会带上抽取进度。

## 0.3.9-tt.23 更新说明

- 新增 286 条画集特典，词库共 1,610 条。「综合全合集」按原有七个主题分组，「戰損系列」在「趣味日常」，狗子第二弹与第一弹都在「养狗日常」。同名特典会显示序号。
- 在「设置 → 生图 → 画集特典盲盒 → 盲盒 3D 外观皮肤」选择「圣诞夜曲」，圣诞树盲盒、姜饼人任务浮条和槲寄生灯串会一起生效。选回其它外观即可恢复。「每楼随机」保留原有十款。

## 0.3.9-tt.22 更新说明

- 点楼层图片的铅笔，AI 先改写草稿。重写时可以关窗，回到原图继续编辑。「应用」只改提示词，「应用并重新生成」才会出图。可从角色库补入人物，锁定原图种子。NAI 可临时换画师、调步数、CFG 和采样器，下一次仍用原方案。
- 从图片菜单或翻页计数打开「挑图与版本对比」，对照同一位置的新旧图和提示词。恢复旧提示词会直接切回已有图片，其他版本也会保留。
- 在角色编辑里试画特写、半身、全身照，选一张做封面。每种构图分别保留最近 10 张。试画会调用当前生图服务，试画图单独保存。
- 聊天里有任务时显示可拖动的浮条，点开可查看排队、写词和出图进度，也可取消任务。在「设置 → 常规 → 界面与入口」可以关闭。
- 盲盒增加像素宝箱、水晶球、萤火瓶、水墨手卷、信封、磁带和拍立得，共 10 款。修复混排标签时误删正文的问题。

## 0.3.9-tt.21 更新说明

1. 在第一台 TT 设备打开柏宝绘，输入插件密码。已经在 tt.20 解锁过的设备，加载新版后会自动迁移有效记录。
2. 从这台设备发起同步。TT 2.5.1 默认已选「扩展商店」。自选同步内容时请保留此项，另一台设备未安装新版时也请选上「第三方扩展」。
3. 另一台设备接收同步并重载后即可使用。只同步「核心设置」或插件文件不会传递解锁记录。普通 SillyTavern 仍只在当前浏览器保存本机记录。

## 使用提示

**含解锁记录的备份也能解锁柏宝绘，请勿转发。** 密码在本机验证，TT 同步的是柏宝绘专用凭据。共用同一个浏览器或 TT 数据目录的人也可能使用该记录。

要清除记录，前往「设置 → 常规 → 界面与入口 → 清除记录」。本机刷新后需重新输入密码。其他设备接收这次同步后生效，之前复制的备份仍然可用。

若看到无法安全验证的提示，请使用 TT，或通过 HTTPS、本机 localhost 打开酒馆。解锁前，自动配图、楼层操作和对外接口均未启动。关闭解锁框可继续聊天。

作者为 [柏柏](https://github.com/baibai-git/ST-BaiBai-Image) / kaelisvespera。[冬雪版](https://github.com/Dtpqs/ST-BaiBai-Image-R3) 相关功能经 Dtpqs 授权合入。

## 第三方组件许可

### vue

The MIT License (MIT)

Copyright (c) 2018-present, Yuxi (Evan) You

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

### fflate

MIT License

Copyright (c) 2026 Arjun Barrett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
