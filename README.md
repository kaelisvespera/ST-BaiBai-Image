# 柏宝绘 · 剧情配图助手

在 TauriTavern 或 SillyTavern 的「扩展 → 安装扩展」里填入 [原安装地址](https://github.com/kaelisvespera/ST-BaiBai-Image)。已经安装的用户直接检查更新，保留现有设置和图库。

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
