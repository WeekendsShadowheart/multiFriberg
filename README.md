# MultiFriberg

一个支持 2–6 人实时联机的 Counter-Strike 职业选手猜谜游戏。

## 已实现

- 服务端房间码、断线重连、2–6 人大厅
- 首页实时展示可加入或可观战的房间，支持公开房间和密码房间
- 对局开始后新加入的用户自动成为观战玩家；所有人可见观战列表，观战玩家可查看每位玩家和机器人的完整猜测数据
- 顶部按钮可切换亮色与暗色主题，并在浏览器中保存选择
- 最后一名人类断线后保留房间 3 分钟，之后自动销毁；15 分钟清理任务负责兜底
- 房主可添加或移除三档机器人；`advent_bot` 前 7 次随机、最后 10 秒推理 1 次，`玩机器_bot` 前 5 次随机、最后 15 秒结合已有结果推理 3 次
- Bo3 / Bo5 / Bo7，分别先到 2 / 3 / 4 胜
- 房主可选择高难、中难、简单和宝宝四档答案池
- 答案通过房间独立的随机牌堆生成，同一牌堆内不重复；教练答案约占 10%
- 难度只限制答案池；所有难度均可搜索和提交完整选手数据库中的人物
- 其他玩家或机器人更新状态时保留本地输入、搜索候选、焦点和光标位置
- 远端普通猜测只局部刷新战报，不重建输入框，避免输入法和移动键盘卡顿
- 同一种难度的机器人可以重复添加，并以 `#2`、`#3` 区分实例
- 房主可设置每局 15–600 秒，默认 90 秒；每人最多 8 次猜测
- 玩家可在本局任意时间投降：投降者本局不能继续猜测或得分，其他玩家不会自动得分并可继续比赛；下一局自动恢复
- 每局结束后居中揭晓完整答案 6 秒，并自动开始下一局
- 超时或所有玩家用完机会时判平；平局不增加胜场
- 输入字符后按前缀、别名和真实姓名提示选手
- 队伍、国籍、动态年龄、位置、Major 冠军和参赛次数对比
- 队伍绿色表示当前队伍相同；黄色只表示答案选手曾效力于猜测项显示的当前队伍
- 国籍全部使用中文；导入时遇到未配置的国家名称会直接终止，避免混入英文
- 当前队伍历史标为 Inactive / Benched 的选手统一归类为“已下放”
- 队伍别名会统一为官方名称（例如 `BC.Game` / `bc.game` 统一为 `BC.Game Esports`）
- Major 数据覆盖选手与教练；教练数据从历届赛事名单、冠军阵容及当时教练任期计算
- 国籍接近判定分为北美、南美、独联体、欧洲、亚洲和非洲六组
- 完全匹配为绿色，接近为黄色；数值属性显示答案更大或更小
- 对手只看到各属性的结果，不会看到猜测的选手
- Liquipedia 官方 MediaWiki API 导入器、限速、重试和本地缓存
- 桌面和移动端响应式界面

## 本地运行

需要 Node.js 20 或更高版本。

```bash
npm install
npm start
```

打开 `http://localhost:3000`。开发时可使用：

```bash
npm run dev
```

## 测试

```bash
npm test
npm run data:check
npm run test:e2e
```

端到端测试默认调用 macOS 的 Google Chrome，并在 `test-artifacts/` 生成桌面和移动端截图。其他系统可设置：

```bash
CHROME_PATH=/path/to/chrome npm run test:e2e
```

## 更新选手数据库

当前 [data/players.json](./data/players.json) 包含 4,892 条选手和教练资料，其中 3,817 条具有完整出生日期与国籍，可进入游戏答案池。四档答案池分别为：高难 3,817 条、中难 682 条、简单 323 条、宝宝难度 77 条。年龄没有存成固定数字，而是在每次对比时由 `birthDate` 和服务器当前日期计算。

按 Liquipedia API 条款设置包含项目地址和联系方式的 User-Agent：

```bash
export LIQUIPEDIA_USER_AGENT='weekends/1.0 (https://your-domain.example; you@example.com)'
npm run data:import
npm run data:check
```

导入器同时读取 Liquipedia 的 Players 与 Coaches 分类、24 届 Valve Major 赛事名单和 Major 统计页。每次 API 请求至少间隔 2 秒，并在 `data/.import-cache/` 缓存响应。需要强制复查全部远程页面时增加 `LIQUIPEDIA_REFRESH=1`。资料字段的手工校订放在 [data/player-overrides.json](./data/player-overrides.json)，当前不包含任何手工选手记录。

数据来自 Liquipedia Counter-Strike Wiki，按 CC BY-SA 3.0 署名使用。HLTV 当前服务条款禁止抓取和制作相似产品，因此本项目没有自动抓取 HLTV。

## 部署

生产环境必须运行 Node Web Service，不能只上传 `public/` 目录，否则 Socket.IO 联机不会工作。Render 和自有 Linux 服务器的完整步骤见 [DEPLOYMENT.md](./DEPLOYMENT.md)。

房间目前保存在单个 Node 进程内。生产部署应保持单实例；若要水平扩容，需要把房间状态迁移到 Redis 或数据库，并接入 Socket.IO Redis Adapter。
