# 第三方开源许可声明（Third-Party Licenses）

本目录 `src/lib/liquidGlass/vendor/` 收录并适配了上游零依赖 WebGL2 液态玻璃渲染核心文件：

- `engine.ts`
- `dom-snapshot.ts`
- `controls/glass/runtime.ts`
- `controls/glass/physics.ts`
- `controls/glass/draw.ts`
- `controls/glass/tokens.ts`

以上核心文件来源于 [`bilalgursen/liquid-glass`](https://github.com/bilalgursen/liquid-glass)（Registry: `https://liquidglass.onemorethink.dev/r/liquid-glass.json`），在保留原始 GLSL 着色器与光学常数的基础上，为 DesktopHub-Lite 桌面端补充了上下文完整销毁、休眠门控、应用内减弱动效与主题色板读取适配。

## 上游 MIT 许可全文

```text
MIT License

Copyright (c) 2026 Bilal Abdullah Gürşen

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
```

## 上游致谢来源（均遵循 MIT 许可）

上游 `bilalgursen/liquid-glass` 的物理与光学折射设计致谢并参考了以下 MIT 开源项目：

- **Glisse** (MIT License)
- **Glass HQ** (MIT License)
- **Liquid Glass Studio** (MIT License)
