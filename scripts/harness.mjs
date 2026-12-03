// 假宿主 harness：不需要启动 DSH 就能验证插件的 HTTP 路由。
//
// 做法：造一个最小 ctx（inject / tools.register / webServer.register），
// import 真插件、跑真 apply()、拿到它注册的 prefix handler，然后直接喂假 req/res。
//
// 用法：node scripts/harness.mjs
//   参考图测试需要一张本地 PNG，默认取环境变量 HARNESS_REF；
//   没有的话跳过那几条用例（其余照跑）。
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'

const PLUGIN = new URL('../lib/index.js', import.meta.url).href
const REF = process.env.HARNESS_REF || ''
const HAS_REF = REF !== '' && existsSync(REF)

let captured = null
const webServer = {
  register(def) { captured = def },
}

const tools = new Map()
const ctx = {
  logger: { info: (m) => console.log('  [log] ' + m) },
  inject(deps, fn) { try { fn(ctx) } catch (e) { console.log('  [inject ' + deps + '] ' + e.message) } },
  tools: { register(tool) { if (tool && tool.name) tools.set(tool.name, tool) } },
  effect(fn) { try { fn() } catch { /* ignore */ } },
  get(name) { return name === 'connection' ? null : undefined },
  webServer,
  systemPrompt: { context: () => () => {} },
  slots: { inject() {}, register() { return {} } },
}

const mod = await import(PLUGIN)
mod.apply(ctx)
if (!captured) { console.log('✘ 路由没挂上'); process.exit(1) }
console.log('路由挂上：' + captured.kind + ' ' + captured.path + '\n')

/** 造一个假 req/res，跑一次 handler。body 分块喂，模拟真实上传。 */
function call(method, url, body) {
  return new Promise((resolve) => {
    const req = new EventEmitter()
    req.method = method
    req.url = url
    req.headers = { host: '127.0.0.1:0', 'x-xmfu-client': '1' }
    const res = {
      statusCode: 200,
      setHeader() {},
      end(payload) { resolve({ status: this.statusCode, text: typeof payload === 'string' ? payload : String(payload || '') }) },
    }
    const pending = captured.handler(req, res)
    if (body !== undefined) {
      const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')
      for (let off = 0; off < buf.length; off += 65536) req.emit('data', buf.subarray(off, off + 65536))
    }
    req.emit('end')
    Promise.resolve(pending).catch((e) => resolve({ status: 0, text: 'HANDLER THREW: ' + e.message }))
  })
}

let failed = 0
function show(label, r, pick, expect) {
  let d = null
  try { d = JSON.parse(r.text) } catch { /* 非 json */ }
  const got = d && pick ? pick(d) : r.text.slice(0, 240)
  const ok = expect === undefined ? true : expect(r, d)
  if (!ok) failed += 1
  console.log((ok ? '  ✓ ' : '  ✘ ') + label + ' → HTTP ' + r.status + ' · ' + JSON.stringify(got))
}

const isOk = (r, d) => Boolean(d && d.ok)
const isErr = (r, d) => Boolean(d && d.ok === false)

console.log('--- 正常路径 ---')
show('GET /state', await call('GET', '/api/xmfu-nai/state'), (d) => ({
  ok: d.ok, version: d.version, hasApiKey: d.config && d.config.hasApiKey,
  model: d.config && d.config.model, editModel: d.config && d.config.editModel,
}), isOk)

// 不带 image → runGenerate，model 应该是设置页的默认模型
show('POST /generate 无 image + quote', await call('POST', '/api/xmfu-nai/generate', {
  prompt: 'a lantern', quote: true,
}), (d) => ({ model: d.model, provider: d.provider, units: d.units }), isOk)

// 带 image → runEdit，model 应该是 editModel。这一条就是 /generate 支持图生图的证明。
if (HAS_REF) {
  show('POST /generate 带 image + quote', await call('POST', '/api/xmfu-nai/generate', {
    image: REF, prompt: 'same alley, sharp lineart', quote: true,
  }), (d) => ({ model: d.model, provider: d.provider, units: d.units }), (r, d) => isOk(r, d) && d.edit === true)

  show('POST /quote 带 image', await call('POST', '/api/xmfu-nai/quote', {
    image: REF, prompt: 'same alley',
  }), (d) => ({ model: d.model, units: d.units }), (r, d) => isOk(r, d) && d.edit === true)
}

show('POST /generate 角色卡组装', await call('POST', '/api/xmfu-nai/generate', {
  scene: 'narrow alley, night',
  character_1: '1girl, silver hair',
  character_2: '1boy, black coat',
  prompt: 'rain',
  quote: true,
}), (d) => ({ ok: d.ok, model: d.model, units: d.units }), isOk)

// 1.35MB prompt：验证 composePrompt 不会因为展开运算符撑爆栈
show('POST /generate 1.35MB prompt', await call('POST', '/api/xmfu-nai/generate', {
  prompt: 'lantern, '.repeat(150000) + 'alley', quote: true,
}), (d) => ({ ok: d.ok }), isOk)

console.log('\n--- 错误路径（信息必须可读）---')
show('POST /generate 空 prompt', await call('POST', '/api/xmfu-nai/generate', { prompt: '', quote: true }),
  (d) => String(d.message || '').slice(0, 120), isErr)

show('POST /generate 26MB body', await call('POST', '/api/xmfu-nai/generate', { prompt: 'x'.repeat(26 * 1024 * 1024) }),
  (d) => String(d.message || '').slice(0, 120), (r, d) => isErr(r, d) && /超过/.test(String(d.message || '')))

show('POST /generate 真调用（应被锅巴守卫拦下）', await call('POST', '/api/xmfu-nai/generate', {
  prompt: 'a lantern in a narrow alley', width: 832, height: 1216, steps: 23,
}), (d) => String(d.message || '').slice(0, 80), isErr)

console.log('\n--- 工具（手机端没有设置页时用 xmfu_nai_config）---')
async function toolCheck(label, fn, expect) {
  let ok = false
  let detail = ''
  try {
    const value = await fn()
    detail = JSON.stringify(value && value.changed
      ? { changed: value.changed, hasKey: value.config && value.config.hasApiKey, masked: value.config && value.config.apiKeyMasked }
      : value).slice(0, 200)
    ok = expect(value)
  } catch (e) {
    detail = 'THREW: ' + e.message
  }
  if (!ok) failed += 1
  console.log((ok ? '  ✓ ' : '  ✘ ') + label + ' · ' + detail)
}

console.log('  已注册工具：' + [...tools.keys()].join(', '))

await toolCheck('xmfu_nai_config 不传参数 = 只读', () => tools.get('xmfu_nai_config').execute({}),
  (v) => v.ok === true && Array.isArray(v.changed) && v.changed.length === 0)

await toolCheck('xmfu_nai_config 改 route=cn（幂等，不改实质配置）', () => tools.get('xmfu_nai_config').execute({ route: 'cn' }),
  (v) => v.ok === true && Array.isArray(v.changed) && v.changed.includes('route'))

// 渲染出来的文本里绝不能出现完整 Key
const cfgTool = tools.get('xmfu_nai_config')
const readValue = await cfgTool.execute({})
const rendered = cfgTool.output.render({}, readValue).map((p) => p.text).join('\n')
const leaks = /pst-xmfu-[A-Za-z0-9]{20,}/.test(rendered)
if (leaks) failed += 1
console.log((leaks ? '  ✘ ' : '  ✓ ') + 'render 里不回显完整 Key' + (leaks ? '（发现完整 Key！）' : ''))

console.log('')
if (failed > 0) {
  console.log('✘ ' + failed + ' 条用例不符合预期')
  process.exit(1)
}
console.log('ok: 全部用例通过' + (HAS_REF ? '' : '（未提供 HARNESS_REF，已跳过参考图用例）'))
