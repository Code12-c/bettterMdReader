# Better MD Reader

在 Obsidian 的 Markdown 阅读模式中逐页阅读，并直接选择文字添加或取消原生高亮。

## 使用方式

- 使用标签页右上角的原生模式切换按钮进入阅读视图。
- 使用鼠标滚轮或方向键逐页阅读。触摸设备使用左右滑动。
- 使用右上角的荧光笔选择颜色。每次进入阅读模式时默认为黄色，所选颜色在当前阅读过程中持续使用。
- 选择文字即添加高亮，再次选择已经高亮的文字会取消选区内的高亮。
- 选择同时包含普通文字和已有高亮时，将选区统一应用当前颜色。
- macOS 上按住 Option（其他桌面平台按住 Alt）选择文字时，可以保留普通选择以复制文字。
- 阅读视图内按 Cmd/Ctrl+Z 撤销最近一次高亮操作。
- 触摸设备支持三击选择句子、四击选择段落，具体手势体验需要在真实设备上验证。
- 高亮写入 Markdown 原文，因此编辑视图也会显示相同高亮。

插件按标签页独立分页。受字体、窗口尺寸或侧栏变化影响时，重新排版并保留阅读位置。右下角的 `Chapter` 和 `Total` 百分比表示当前章节与整篇笔记的剩余阅读比例，按实际文字位置计算；无章节的文档只显示 `Total`。

## 本地开发

项目使用 TypeScript、Obsidian API 和 esbuild。

```bash
npm install
npm run build
npm test
```

开发时运行 `npm run dev`，保存源文件后自动重新构建。

在独立的测试库的 `.obsidian/plugins/better-md-reader/` 中放置以下文件，再启用社区插件。

- `main.js`
- `manifest.json`
- `styles.css`

## 实现

- `src/main.ts` 管理原生 Markdown 视图、每个标签页的阅读状态、颜色和文件更新。
- `src/pagination.ts` 基于实际渲染宽高计算离散页面及翻页行为。
- `src/progress.ts` 根据原文位置计算章节和全文剩余进度。
- `src/dom-map.ts` 将阅读界面的字符位置对应到 Markdown 源文件。
- `src/source.ts` 处理 Markdown 选区、原生高亮、文本位置和事务修改。

阅读视图继续使用 Obsidian 的 Markdown 渲染器。编辑状态、目录跳转、外部文件更新以及主题变化通过相应的 Obsidian 接口同步。

对于代码、数学公式、嵌入笔记生成的内容，或无法可靠映射到源文档的选区，插件会避免修改原始语法。链接需要完整选中后才能高亮。

## 验证

`npm test` 验证原文位置映射、高亮添加和取消、重复文字、格式、链接、表格和位置恢复。桌面集成验证使用独立的 Obsidian Sandbox 测试库；移动端实体设备和更多第三方渲染插件组合仍需验证。

## License

Better MD Reader is licensed under the [MIT License](LICENSE).
