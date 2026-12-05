# PurrFlow · 猫猫流畅助手 v0.1.0

独立 SillyTavern 前端扩展，针对安卓浏览器前后台切换与流式输出。实验版，未在永恒或柏宝箱实机验证。

## 安装

在酒馆「扩展 → 安装扩展」粘贴 `https://github.com/Manon989/ST-PurrFlow.git` 。仓库根目录直接包含 manifest.json、index.js、style.css，无需 npm 构建。

也可将整个 ST-PurrFlow 目录解压到 SillyTavern 的 data/<用户目录>/extensions/，或 public/scripts/extensions/third-party/（所有用户安装）。重启酒馆服务并刷新页面。

## 推荐使用

1. 保留默认后台恢复和装饰动画暂停。
2. 打开「接管原生流式设置」：保存原生 streaming_fps、smooth_streaming、stream_fade_in 设置。默认智能策略初始 18 FPS，依据已完成的前台生成的长任务占比调整至 12–24 FPS。不会接管已经开始的一轮；建议在空闲时切换。关闭逐字平滑可以减少人为排队，但输出仍受模型/网络分块影响。
3. 滑动降载和正文图片提示优化默认关闭，按需测试。前者暂时关闭消息背景 backdrop-filter，后者只对尚未完成加载的普通正文图片添加浏览器提示，不保证阻止已发起请求。
4. 性能实验室可主动采样 3 秒；生成时监听内核支持的长任务或长动画帧接口。只有展开面板才合并更新诊断界面。流式事件不是网络原始包，最大间隔不是网络延迟；回调 FPS 不是 GPU 实际呈现帧率。后台期间的事件间隔不纳入统计。
5. 卸载前点击「关闭并恢复原生设置」，确认恢复提示，再禁用或删除扩展。插件只恢复仍等于自己最后写入值的原生设置，保留不同的手动设置。原生设置由酒馆自己持久化，插件的备份储存在当前浏览器 localStorage；清理浏览器数据或更换浏览器前先恢复。

## 边界

- 不修改聊天数据、提示词、请求正文、网络连接、存档、原生函数或全局定时器。
- 不请求唤醒锁、不播放无声音乐、不模拟前台、不自动重试、不补发生成请求。
- 后台恢复只暂停自身的诊断任务和指定背景动画，并测量首帧回调时间；无法唤醒被安卓冻结的进程，无法保证网络连续输出或消除所有集中吐字。
- 自动 FPS 仅调整下一轮，不替换酒馆的流式处理器。没有长任务接口时保持初始推荐值。
- 不提供逐条正则耗时或第三方脚本归因，尚未实现。未进行联合实机测试，不能保证无冲突。
- 本地保存设置，不上传数据。

## 与柏宝箱的分工（源码初审）

参考 [ST-BaiBai-Tools](https://github.com/baibai-git/ST-BaiBai-Tools)：

- src/chat/longChatRender.js：已有楼层渲染、滚动锚点管理，PurrFlow 不接管。
- src/chat/streamingRegexDefer.js：已有流式美化正则延迟处理（依赖柏宝库桥接），PurrFlow 不修改正则。
- src/features/perfTrace.js：已有深度性能追踪，PurrFlow 只保留浏览器原生轻量采样，不包装全局 fetch、JSON 或事件发送函数。
- src/features/globalGuards.js：已有页面隐藏时清理非编辑选区的逻辑，PurrFlow 不操作选区。
- src/features/generationLifecycle.js：已有生成停止/重试协调逻辑，PurrFlow 不发送或重试生成请求。

兼容测试时先保持流式原生设置接管、滑动降载及图片提示优化关闭（默认如此）；再逐项测试。

## 实机验证建议

同一角色卡、聊天、预设，分别测试生成时回到前台（5/30/60 秒）、长聊天滚动、生成结束后回复完整性。如果发现异常先关闭并恢复原生设置。不要在重要聊天首次试验实验开关。

参考：https://docs.sillytavern.app/for-contributors/writing-extensions/
