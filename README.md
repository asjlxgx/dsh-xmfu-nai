# dsh-xmfu-nai

在 DeepSeek Harness（DSH）里用 `pst-xmfu-` API Key 直接调用 **XMFU 公共出图 API**。能力对齐 `dsh-rinko-nai`：原生工具 + 设置页 + 本地图片保存 + 同源内联图片链接。

## 本版新增（v1.2.0）：手机端也能改 Key（`xmfu_nai_config`）

### 症状：手机上的 DSH Go 根本没有填 Key 的地方

设置页是**桌面 UI 的一个 slots 插槽**：

```js
ctx.slots.inject('settings.section', () => ...)
```

DSH Go / web profile 不渲染这个插槽，所以整个「XMFU NAI」设置面板在手机上不存在 —— 不是 Key 没填，也不是插件没加载
（`GET /api/xmfu-nai/state` 能返回 `401 unauthorized`，说明路由就挂在那儿，只是被宿主鉴权挡了）。

### 解决：新增 `xmfu_nai_config` 工具，完全不依赖界面

在手机上直接跟助手说一句就行：

```text
把 xmfu 的 key 设成 pst-xmfu-xxxxxxxx
```

它会调 `xmfu_nai_config({ apiKey: 'pst-xmfu-…' })`，写进 `<DSH_HOME>/xmfu-nai/config.json`，立刻生效。

支持改的字段：`apiKey` / `clearKey` / `apiKeyEnv` / `route` / `baseUrl` / `provider` / `model` / `editModel` /
`width` / `height` / `steps` / `scale` / `negativePrompt` / `promptSuffix` / `quoteGuard` / `member`。

不传任何参数 = 只读当前配置，**Key 只回掩码**（`pst-xmfu-6…baf0`），永不回显完整值。

### 三条不需要界面的填 Key 路径（优先级从高到低）

插件读凭据的顺序是：

1. **环境变量** `XMFU_API_KEY`（变量名可改）
2. **`<DSH_HOME>/.credentials.yaml`** 的 `refs:` 段：
   ```yaml
   refs:
     XMFU_API_KEY: pst-xmfu-xxxxxxxxxxxxxxxx
   ```
   这个文件本来就是给「没有界面」的场景准备的，和 `SILLYDREAM_API_KEY` 等已有条目同一套写法。
3. **`<DSH_HOME>/xmfu-nai/config.json`** 的 `apiKey` 字段（设置页和 `xmfu_nai_config` 写的就是这里）

## 本版新增（v1.1.0）：向 dsh-rinko-nai 对齐

### 1. `POST /generate` 支持参考图（原来只走文生图）

旧版 `/generate` 只调 `runGenerate()`，body 里的 `image` 被完全忽略 —— 也就是说**从脚本/HTTP 根本没法图生图**，只能靠 agent 工具。现在：

```bash
# 带 image 就走参考图编辑，不带就还是文生图
curl -X POST http://127.0.0.1:<DSH端口>/api/xmfu-nai/generate \
  -H 'content-type: application/json' -H 'x-xmfu-client: 1' \
  -d '{"image":"D:/ref.png","prompt":"same alley, sharp lineart","quote":true}'
```

顺带修掉一个会让图生图静默失败的坑：`readBody` 原来全局 1MB 上限，而一张 1216×832 的 PNG 转 base64 是 **2.6MB**，超限后 body 被截断 → `JSON.parse` 失败 → 解析成空对象 → 报「提示词为空」。现在 `/generate`、`/test` 单独给 24MB 预算。

### 2. 提示词组装的参数和 rinko 一致

新增 `composePrompt()`，与 `dsh-rinko-nai` 同序同参：

```text
scene → character_1 → character_2 → characters[] → prompt
```

两个插件的调用参数可以互换，`xmfu_nai_image` 和 `xmfu_nai_img2img` 都支持 `scene` / `character_1` / `character_2` / `characters`。

### 3. 图生图不再硬编码成 GPT Image

旧版 `buildEditBody()` 无论传什么模型都会强制换成 `gpt-image-2.5`。按站点能力表，NovelAI 模型里只有 `nai-diffusion-5-full-medium` 明确写了「不支持参考图」，其余都能做参考图编辑。现在按模型 ID 分流：

| 图生图模型 | 提交形状 |
|---|---|
| `gpt-image-*` | `size` + `image`（OpenAI 风格） |
| `nai-*` | 和文生图同一个 body（`novelai` 参数块 + 负面词 + 步数 + CFG），多带一个 `image` |

设置页新增「图生图模型」一项，默认仍是 `gpt-image-2.5`（保持原行为）。

### 4. 429 / 502–504 退避重试

`apiRequest()` 遇到限流和网关抖动会退避重试，不再把第一发失败直接抛给用户。

### 5. 配置写盘不再静默失败

`saveConfig()` 原来是「写 tmp → rename」，失败只 `log` 一句就结束：内存里是新值、盘上是旧值，重启后设置自己变回去。现在 rename 失败退化为直写，两条路都失败才报错。

### 6. 封号会被明确说出来

`ACCOUNT_SUSPENDED` 现在会追加一句人话说明，而不是让人以为是插件坏了：

```text
HTTP 403 · ACCOUNT_SUSPENDED · 账号已被封禁，无法使用 API 调用
→ XMFU 账号已被封禁，所有 /v1 调用都会被拒。插件本身没问题，
  需要去 xmfu.cc 联系站方申诉解封（换 Key 也一样）。
```

### 7. 顺手修掉内联图片的硬编码端口

`imageInlineMd()` 原来 fallback 写死 `127.0.0.1:43129`，而 DSH 的 webServer 端口每次启动都会变（实测见过 6965、2103）。现在拿不到真实 host 就不给假链接。

### 8. 超限 body 明确拒绝，不再静默截断

被截断的 body 会 `JSON.parse` 失败 → 解析成 `{}` → 报「提示词是空的」，看起来像用户没填。现在直接说清楚：

```text
请求体 26.0MB 超过 24MB 上限，已拒绝。参考图建议改用本地文件路径，别整段塞 base64。
```

### 9. `/quote` 带参考图也走图生图估算

旧版 `/quote` 只按文生图报价，带 `image` 时会用错模型、报错价。现在带图就走 `runEdit({quote:true})`。

### 10. 图生图支持 `count`

旧版 `runEdit` 只出一张，`count` 被静默忽略。现在和文生图一样支持 1–4 张，每张独立任务、种子递增、锅巴按张数累计。

## 能力

- `xmfu_nai_image`：文生图（NovelAI / GPT Image），`quote=true` 只估算锅巴不提交任务。
- `xmfu_nai_img2img`：参考图编辑，走 `/v1/images/edits`，输入本地图片路径或 data URL。
- `xmfu_nai_infill`：局部重绘。公共 API 不支持遮罩字段，本工具把底图作为参考图上传，用提示词描述要改的区域；要精确遮罩请用 XMFU 网页版。
- `xmfu_nai_status`：Key 有效性、模型数、默认参数、最近一次生成。锅巴余额公共 API 查不到，去网页端看。
- 默认模型 `nai-diffusion-4-5-full`，**非会员 20 锅巴/张**；设置页勾上「我是会员」后不扣锅巴、跳过确认码守卫。
- 锅巴守卫：公共 API **没有报价接口**，所以非会员每次生成前用本地估算表给出「预计约 N 锅巴」和一次性确认码（6 位，5 分钟有效，只能用一次）。只有用户本人回复确认码后，模型才允许带 `paid_code` 重试。
- 图片落到本机 `~/.dsh/media/xmfu-nai/`，并通过同源路由 `/api/xmfu-nai/file?path=...` 在会话里直接显示。

## API 依据

前端站点：`https://www.xmfu.cc/app#studio`
默认线路：`https://api.xmfu.cn`

站点 API 密钥页面里两套接入格式共用同一把 `pst-xmfu-` Key。本插件用**公共 /v1 任务接口**（实测可用）：

```text
GET  /v1/models                    可用模型（同时用来验证 Key）
GET  /api/v1/capabilities          站点模型能力表（只读）
POST /v1/images/generations        文生图 → 202 + taskId + pollUrl
POST /v1/images/edits              GPT Image 参考图编辑 → 同上
GET  /v1/tasks/{taskId}            轮询；succeeded 时 data[0].b64_json
```

请求示例：

```http
POST /v1/images/generations
Authorization: Bearer pst-xmfu-...
Content-Type: application/json
Idempotency-Key: <uuid>

{
  "model": "nai-diffusion-4-5-full",
  "prompt": "1girl, cherry blossoms",
  "size": "832x1216",
  "n": 1,
  "response_format": "b64_json",
  "novelai": {
    "negative_prompt": "lowres, bad anatomy, blurry",
    "steps": 23,
    "scale": 7
  }
}
```

注意事项：

- `n` 目前只支持 1；要出多张必须分别提交任务、各自不同的幂等键（插件已按 `count` 循环处理）。
- `response_format` 只能填 `b64_json`；结果在轮询完成后的 `data[0].b64_json`，解码即 PNG。
- 不要再调用网页版会话接口 `/api/v1/generations`，API Key 会返回 `INVALID_SESSION`。旧版插件就是错在这里。
- `api.xmfu.cc` 曾返回 `503 SERVICE_MAINTENANCE`，默认走 `.cn`。

## 安装

Windows：

```powershell
powershell -ExecutionPolicy Bypass -File install-xmfu-nai.ps1
```

脚本会：

1. 复制插件到 `<DSH_HOME>\plugins\dsh-xmfu-nai`
2. 在 `profiles\desktop\package.json` 和 `profiles\web\package.json` 写入 `dependencies["dsh-xmfu-nai"] = "link:../../plugins/dsh-xmfu-nai"`
3. 把 `dsh-xmfu-nai` 加进两个 profile 的 `dsh.profile.bundles`
4. 给两个 profile 建 `node_modules\dsh-xmfu-nai` junction
5. 做 `node --check` 语法校验

安装后完全退出并重启 DSH。

## 配置 API Key

先去 XMFU Studio 创建 Key：

- 打开 `https://www.xmfu.cc/app#studio`
- 进 API 密钥页面
- 创建 Key，形如 `pst-xmfu-...`

插件读取优先级：

1. 环境变量 `XMFU_API_KEY`
2. `<DSH_HOME>/.credentials.yaml` 的 `refs.XMFU_API_KEY`
3. 设置页里保存的 `apiKey`

推荐写法：

```yaml
version: 1
refs:
  XMFU_API_KEY: pst-xmfu-xxxxxxxxxxxxxxxx
records: {}
```

也可以在 设置 → XMFU NAI 里直接粘贴 Key，保存在 `<DSH_HOME>/xmfu-nai/config.json`。

## 设置页

设置 → XMFU NAI：

- API Key / 环境变量名 / API 线路（只填域名，不带 `/v1`）
- Provider（novelai / gpt-image）/ Model
- 宽、高、步数、CFG、采样器、噪声调度
- 高级开关：把采样器/噪声调度发给上游（默认关，用接口默认值最稳）
- 默认负面词 / 提示词前缀 / 张数 / 种子
- 锅巴守卫开关
- 检查连接 / 拉取模型表 / 只估算锅巴 / 测试出图（带确认码输入框）

默认参数 `832×1216 / 23 步 / nai-diffusion-4-5-full`，非会员 20 锅巴/张。**开会员就在设置页勾上「我是会员」**，出图不扣锅巴、不走确认码。放大尺寸、提高步数对 v4.5 full 仍按 20 锅巴/张估算。

## 对话里怎么用

```text
画一张 1girl, silver hair, fox ears, purple kimono, soft light

用 xmfu 估算一下：1girl, solo, white hair, blue eyes

把 D:\pics\base.png 图生图，改成赛博朋克夜景，保留人物构图
```

如果要花钱，工具会返回：

```text
⛔ 本次 XMFU 出图会消耗锅巴，按用户要求先拦下，没有提交任何任务。
估算消耗：约 8 锅巴...
确认付费请回复确认码 123456
```

用户本人回复 `123456` 后，助手才能带 `paid_code` 再跑一次。设置页「测试出图」同理：先点一次拿到确认码，填进「锅巴确认码」再点一次。

## 文件

```text
dsh-xmfu-nai/
  lib/index.js              宿主侧：工具、公共 API、估算守卫、任务轮询、base64 解码
  lib/client.js             浏览器侧：设置页
  cordis.patch.yml          bundle 补丁
  package.json
  install-xmfu-nai.ps1      Windows 安装脚本
  scripts/smoke.mjs         模块导入烟雾测试
  scripts/e2e.mjs           端到端验证（会真实消耗少量锅巴）
```

## 校验

```bash
npm run check      # 三个文件语法
npm run smoke      # 模块能加载、工具都注册上了
npm run harness    # 假宿主跑真路由（不需要启动 DSH，不花钱）
node scripts/e2e.mjs   # 端到端，会真花锅巴，且账号必须未被封禁
```

`npm run harness` 是这套代码的主要验证手段：它造一个最小 ctx（`inject` / `tools.register` / `webServer.register`），
`import` 真插件、跑真 `apply()`，然后直接喂假 `req`/`res` 给插件注册的 prefix handler。默认会跳过参考图相关用例，
给一张本地 PNG 就能跑全（返回的 `model` 是 `editModel` 而不是默认模型，就证明 `/generate` 的 image 分支通了）：

```bash
HARNESS_REF=D:/work/ref.png npm run harness
```

## 备注

公共 API 返回的是 Base64 PNG，插件直接解码写到本地 `~/.dsh/media/xmfu-nai/`，不依赖云端 72 小时过期。
