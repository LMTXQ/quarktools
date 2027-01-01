/*
 * quark-auto-save-config · 页面逻辑自检测试
 *
 * 用法：node tests/qas_selftest.js   （在 quark-auto-save-config 目录下执行）
 *
 * 原理：从 qas_config_builder.html 提取 <script> 内容，在 Node vm 沙箱里
 * 配一个极简 DOM/网络替身后执行，然后直接调用页面里的纯逻辑函数做断言。
 * 不需要浏览器，也不需要中继/青龙。
 *
 * 背景：2026-12-25 曾发生「validate() 引用了被误删的 var names = {} 声明，
 * 导致有任务名时点推送完全无反应」的静默崩溃。本用例组重点守卫该链路：
 *   用例 1  —— validate() 在有任务名/cookie 的真实表单状态下不得抛异常
 *   用例 2  —— 同名任务必须产生“任务名称重复”提醒（即 names 检测真的在工作）
 *   用例 3  —— 回归模拟：故意删掉 var names = {} 声明，validate() 必须抛
 *              ReferenceError —— 证明这组用例有能力拦截同类回归
 *   用例 4-7 —— 顺带锁住 validate / emptyOverwriteWarnings 的其他关键行为
 *   用例 8  —— 预览弹窗：服务端面包屑（分享根↔子目录双向导航）、缺失预设
 *              警告条、规则徽章与统计结构
 *   用例 9  —— buildConfig() 必须把内置预设随 magic_regex 下发（同日事故：
 *              任务 pattern=$TV_MAGIC 而配置里无定义，引擎按普通正则处理，
 *              每次运行转存 0 个文件）
 *   用例 10 —— 读取/导入时过滤与内置一致的预设，推送时自动补齐（回环安全）
 *   用例 11 —— previewTask 预览请求体必须合并内置预设（同日误报事故：
 *              导入的配置过滤了与内置一致的预设，预览请求没带上它们，
 *              中继把 $TV_MAGIC 判为未定义 → 警告误报 + 按普通正则匹配）
 *   用例 12 —— 单任务执行纯逻辑：single_* 独立配置名、专用任务名、主任务
 *              命令推导（含主配置名→替换 / 无参数→追加 / 空命令）、
 *              buildSingleConfig 只留目标任务且剥离 runweek/enddate
 *   用例 13 —— 定时任务管理纯逻辑：cron 表达式校验（含模板回环）、GET /crons
 *              归一化、主任务识别、时间格式化、PUT 请求体构建、列表渲染
 *              （主任务高亮、启停徽章、模板下拉、编辑框、按钮、XSS 转义）
 *   用例 14 —— 新建主任务与标签过滤：labels/tags 双字段标签判定与严格过滤、
 *              cronIsEnabled 启停判定（isDisabled 优先、status 回退）、新建
 *              请求体构建（默认名/默认命令/trim、不含标签字段）、POST /crons
 *              extra 附加字段（{labels}/{tags}/null 三级降级）与请求参数截获、
 *              模板下拉选项、模板选中写入输入框（cronCreate 降级链依赖真实
 *              青龙，不测）
 *   用例 15 —— 表单交互纯逻辑：qlCfg 参数归一/默认值、addTask 路径继承
 *              （TASKNAME 占位与随任务名替换）、pattern 填预设自动注册、
 *              改链接清失效状态、运行星期勾选、任务插件中间态、链接失焦
 *              补名、esc/fmtSize/copyJson/openQl
 *   用例 16 —— 账号 Cookie：增删改、首账号徽章、内容转义、splitCookie
 *              多行拆分与 __uid 分段
 *   用例 17 —— 导入/清空/任务复制：importJson 三态、resetForm 确认清空、
 *              copyTask 剥离运行期字段、applyConfigToForm 的 cookie 字符串
 *              与 push_config 回填回环
 *   用例 18 —— 校验提醒补充（__uid/链接格式/无任务/魔法正则/推送渠道）
 *              与 buildConfig 组装规则（cookie 过滤、空任务跳过、未知字段
 *              保留、布尔开关、onlyIndex、超长特殊字符边界与渲染转义）
 *   用例 19 —— 推送配置用户路径：校验阻止、软提醒取消、防覆盖提醒取消、
 *              网络失败、成功推送+触发重启（fetch 路由 + 弹窗应答驱动）
 *   用例 20 —— 青龙连接：getToken 前置错误、api HTTP/返回码归一、testQl
 *              三种结果、pullFromQl 四种结果
 *   用例 21 —— 预览/运行日志失败路径：前置校验弹窗、中继报错、网络异常、
 *              日志 <pre> 转义、未找到任务、接口不支持
 *   用例 22 —— 同步脚本状态汇总（新增/二进制跳过/目录失败/单文件失败）与
 *              runTask 四连前置防呆提示
 *   用例 23 —— 粘贴导入任务：剪贴板直读、手动粘贴框（uiPrompt 驱动）、
 *              非法/非对象 JSON 提示、shareurl_ban 不随导入
 *   用例 24 —— 魔法正则渲染安全：恶意键名不进 onclick（下标传参防
 *              属性解码后引号复活注入），删除/预设添加/编辑交互不回归
 *
 * 中继（qas_relay.py）的对应自检见 tests/qas_relay_test.py。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ---------- 极简 DOM 替身 ---------- */
function makeElement() {
  // classList 真实跟踪：页签切换（on）与卡片折叠（collapsed）断言依赖它。
  // toggle 兼容两参 toggle(cls, force)（页面 taskHeadClick/showConfirm 用到）。
  const classes = new Set();
  return {
    value: '', textContent: '', innerHTML: '', className: 'status', checked: false,
    style: {},
    classList: {
      add() { for (var i = 0; i < arguments.length; i++) classes.add(arguments[i]); },
      remove() { for (var i = 0; i < arguments.length; i++) classes.delete(arguments[i]); },
      toggle(cls, force) {
        var on = force === undefined ? !classes.has(cls) : !!force;
        if (on) classes.add(cls); else classes.delete(cls);
        return on;
      },
      contains(cls) { return classes.has(cls); },
    },
    addEventListener() {}, focus() {}, select() {}, scrollIntoView() {},
    setSelectionRange() {}, // copyJson 全选复制（沙箱替身补齐）
    setAttribute() {}, removeAttribute() {},
    appendChild() {}, removeChild() {},
  };
}
function makeDocument() {
  const els = {};
  return {
    getElementById(id) { if (!els[id]) els[id] = makeElement(); return els[id]; },
    createElement() { return makeElement(); },
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    addEventListener() {},
    execCommand() { return true; },
    body: { appendChild() {}, removeChild() {} },
  };
}
function makeSandbox() {
  const sb = {
    console,
    document: makeDocument(),
    navigator: {},
    setTimeout(fn) { if (typeof fn === 'function') { try { fn(); } catch (e) { /* 忽略回调异常 */ } } return 0; },
    clearTimeout() {},
    setInterval() { return 0; }, // 页面心跳轮询，测试环境不跑
    clearInterval() {},
    fetch() { return Promise.resolve({ json() { return {}; } }); },
    Blob: class FakeBlob { // syncOutput 用 new Blob([text]).size 显示字节数
      constructor(parts) { this.size = Buffer.byteLength(String((parts || []).join('')), 'utf8'); }
    },
  };
  sb.window = sb; // 页面里 window.__QAS_CFG 之类的引用
  sb.addEventListener = function () {}; // window.addEventListener（pagehide 等）
  return sb;
}

/* ---------- 加载页面脚本（可选注入回归模拟） ---------- */
function loadPage(opts) {
  opts = opts || {};
  const html = fs.readFileSync(path.join(__dirname, '..', 'qas_config_builder.html'), 'utf8');
  const m = html.match(/<script>([\s\S]*)<\/script>/);
  if (!m) throw new Error('qas_config_builder.html 里找不到 <script> 区块');
  let src = m[1];

  if (opts.removeNamesDecl) {
    // 回归模拟：删掉 names 声明，重现 2026-12-25 的静默崩溃
    const patched = src.replace(/^ {2}var names = \{\};[^\n]*\n/m, '');
    if (patched === src) throw new Error('【测试设施故障】没找到 var names 声明行，无法模拟回归');
    src = patched;
  }

  const sb = makeSandbox();
  if (opts.boot) sb.__QAS_CFG = opts.boot; // 注入启动凭据，走 init 的 boot 分支
  if (opts.fetch) sb.fetch = opts.fetch;   // 脚本运行前装好 fetch 路由
  vm.createContext(sb);
  vm.runInContext(src, sb, { filename: 'qas_config_builder.html#script', timeout: 5000 });
  return sb;
}

/* ---------- 断言与用例 ---------- */
let failed = 0;
function check(name, cond, detail) {
  if (cond) { console.log('  PASS  ' + name); }
  else { failed++; console.log('  FAIL  ' + name + (detail ? '  → ' + detail : '')); }
}
function fillCommonForm(sb) {
  sb.state.cookies.push('__uid=123; __pus=abc; __puus=def');
  sb.state.tasklist.push({
    taskname: '测试剧', shareurl: 'https://pan.quark.cn/s/abcd1234',
    savepath: '/影视/测试剧', pattern: '', replace: '',
  });
}

/* ---------- 新增辅助：真实宏任务刷新 / fetch 路由 / 弹窗应答 ---------- */
/* 沙箱里的 setTimeout 是即时的，promise 链全部走微任务；等一个真实宏任务即可冲刷干净 */
function flush(ms) { return new Promise(function (r) { setTimeout(r, ms || 20); }); }
/* fetch 响应替身：api()/pvFetch()/syncScripts() 都会用到 ok/status/json()/text() */
function fakeRes(body, opts) {
  opts = opts || {};
  return {
    ok: opts.ok !== false, status: opts.status || 200,
    json: function () { return Promise.resolve(body); },
    text: function () { return Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)); },
  };
}
/* 按 URL 前缀路由的 fetch 替身。r = { url: 前缀或谓词, body: 值或函数(url,opts),
 * reject: 字符串 → 直接抛错 }；未命中任何路由时抛错，暴露 mock 遗漏 */
function fetchRouter(routes) {
  return function (url, opts) {
    for (var i = 0; i < routes.length; i++) {
      var r = routes[i];
      var hit = typeof r.url === 'function' ? r.url(url, opts) : String(url).indexOf(r.url) === 0;
      if (hit) {
        if (r.reject) return Promise.reject(new Error(r.reject));
        var body = typeof r.body === 'function' ? r.body(url, opts) : r.body;
        return Promise.resolve(fakeRes(body, r));
      }
    }
    return Promise.reject(new Error('【测试设施】fetch 路由未命中：' + url));
  };
}
/* 驱动确认/提示/输入弹窗：轮询 cfmResolveFn 出现后以 value 应答（输入型可先填 input） */
async function answerDialog(sb, value, input) {
  for (var i = 0; i < 60 && !sb.cfmResolveFn; i++) await flush(5);
  if (input != null) sb.document.getElementById('cfmInput').value = input;
  sb.cfmResolve(value);
  await flush(10);
}
/* 读取最近一次弹窗正文。cfmMsg 现在由 cfmRender 结构化渲染（innerHTML：
   首行 → .cfm-title 主问句，“·”行 → 要点 li，其余 → 补充 div），
   沙箱假元素的 textContent 不再被赋值，这里从 innerHTML 还原纯文本语义。 */
function lastDialogMsg(sb) {
  const el = sb.document.getElementById('cfmMsg');
  if (el.textContent) return el.textContent;
  return String(el.innerHTML || '')
    .replace(/<\/(div|li)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\n{2,}/g, '\n')
    .replace(/^[\n]+/, '')
    .replace(/[\n ]+$/, '');
}
/* 填写青龙连接表单（各网络类用例共用） */
function fillQlForm(sb, o) {
  o = o || {};
  sb.document.getElementById('qlBase').value = o.base === undefined ? 'http://ql.test:5700' : o.base;
  sb.document.getElementById('qlCid').value = o.cid === undefined ? 'cid-x' : o.cid;
  sb.document.getElementById('qlCs').value = o.cs === undefined ? 'cs-x' : o.cs;
  sb.document.getElementById('qlPath').value = o.path || '';
  sb.document.getElementById('qlFile').value = o.file || '';
  sb.document.getElementById('qlCron').value = o.cron === undefined ? '' : o.cron;
  sb.document.getElementById('qlRestart').checked = o.restart !== false;
}
/* 青龙 API 路由（token + 指定 detail 返回），多数网络用例的最小公共集 */
function qlRoutes(extra) {
  var routes = [
    { url: '/ql/auth/token', body: { code: 200, data: { token: 'TK' } } },
  ].concat(extra || []);
  return routes;
}

/* 用例 1：validate() 在真实表单状态下不得抛异常（直接对应刚修的 bug） */
function test1_validateNoThrow() {
  console.log('[用例1] 有任务名时 validate() 不得抛异常');
  const sb = loadPage();
  fillCommonForm(sb);
  let err = null, v = null;
  try { v = sb.validate(); } catch (e) { err = e; }
  check('validate() 不抛异常', !err, err && err.stack);
  if (err) return;
  check('返回 ok=true（无硬错误）', v.ok === true, JSON.stringify(v.errors));
  check('返回 warnings 为字符串（与推送逻辑的用法一致）', typeof v.warnings === 'string');
  check('无 cookie 缺失提醒（cookie 已填）', v.warnings.indexOf('没有填写任何账号') < 0);
}

/* 用例 2：同名任务提醒 —— 证明 names 重名检测真的在工作 */
function test2_duplicateName() {
  console.log('[用例2] 任务重名检测正常产出提醒');
  const sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist.push({
    taskname: '测试剧', shareurl: 'https://pan.quark.cn/s/ffff0000',
    savepath: '/影视/测试剧2', pattern: '', replace: '',
  });
  const v = sb.validate();
  check('出现“任务名称重复：测试剧”提醒',
    v.warnings.indexOf('任务名称重复：测试剧') >= 0,
    JSON.stringify(v.warnings));
}

/* 用例 3：回归模拟 —— 删掉声明后必须复现 ReferenceError（拦截能力证明） */
function test3_regressionSimulation() {
  console.log('[用例3] 回归模拟：删除 var names 声明后必须抛错');
  const sb = loadPage({ removeNamesDecl: true });
  fillCommonForm(sb);
  let err = null;
  try { sb.validate(); } catch (e) { err = e; }
  check('validate() 抛出异常（用例组具备拦截该回归的能力）',
    !!err, '删掉声明后 validate() 居然没抛——测试设施或页面结构变了，需要人工检查');
  if (err) {
    check('异常类型为 ReferenceError 且指向 names',
      err instanceof ReferenceError || /names/.test(String(err.message)), String(err));
  }
}

/* 用例 4：TASKNAME 占位未替换的提醒 */
function test4_tasknamePlaceholder() {
  console.log('[用例4] 保存路径 TASKNAME 占位提醒');
  const sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist[0].savepath = '/影视/TASKNAME';
  const v = sb.validate();
  check('出现“TASKNAME 占位未替换”提醒',
    v.warnings.indexOf('TASKNAME') >= 0, JSON.stringify(v.warnings));
}

/* 用例 5：结束日期格式是硬错误 */
function test5_enddate() {
  console.log('[用例5] 结束日期格式错误属于硬错误（阻止推送）');
  const sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist[0].enddate = '2026/12/31'; // 错误格式：应为 YYYY-MM-DD
  const v = sb.validate();
  check('返回 ok=false 且错误含“结束日期”',
    v.ok === false && v.errors.indexOf('结束日期') >= 0,
    JSON.stringify(v.errors));
}

/* 用例 6：空配置覆盖防呆判定 */
function test6_emptyOverwriteWarnings() {
  console.log('[用例6] 空配置覆盖防呆（emptyOverwriteWarnings）');
  const sb = loadPage();
  const f = sb.emptyOverwriteWarnings;
  check('本地空 vs 青龙有任务+cookie → 两条提醒',
    (() => {
      const w = f({ tasklist: [], cookie: [] }, { tasklist: [{}, {}], cookie: ['abc'] });
      return /2 个任务/.test(w) && /Cookie/.test(w);
    })());
  check('两边都有内容 → 不提醒',
    f({ tasklist: [{}], cookie: ['a'] }, { tasklist: [{}], cookie: ['a'] }) === '');
  check('青龙本来为空（首次部署）→ 不提醒',
    f({ tasklist: [], cookie: [] }, { tasklist: [], cookie: [] }) === '');
  check('字段缺失（旧配置）→ 不抛异常',
    (() => { try { return f({}, { tasklist: [{}] }) !== undefined; } catch (e) { return false; } })());
}

/* 用例 7：正则编译硬错误 */
function test7_badRegex() {
  console.log('[用例7] 非法正则属于硬错误（阻止推送）');
  const sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist[0].pattern = '([unclosed'; // 编译不过
  const v = sb.validate();
  check('返回 ok=false 且错误含“正则匹配无法编译”',
    v.ok === false && v.errors.indexOf('正则匹配无法编译') >= 0,
    JSON.stringify(v.errors));
}

/* 用例 8：预览弹窗渲染 —— 服务端面包屑（双向导航）、缺失预设警告、规则徽章、统计结构 */
function test8_renderPreview() {
  console.log('[用例8] 预览弹窗渲染 renderPreview（服务端面包屑）');
  const sb = loadPage();
  const sample = {
    total: 5, matched: 4, dir_count: 2, savepath: '/影视/测试剧',
    paths: [{ fid: 'd1', name: '目录A' }, { fid: 'd2', name: '目录B' }],
    fid: 'd2', link_fid: 'zzz-link',
    warnings: ['匹配表达式 $TV_MAGIC 是内置预设，但配置 magic_regex 中没有它的定义'],
    rule: {
      pattern: '$TV_MAGIC', replace: '',
      expanded_pattern: '.*\\.(mp4|mkv)$', expanded_replace: '{TASKNAME}.{SXX}E{E}.{EXT}',
      magic: true,
    },
    list: [
      { name: 'S01E01.mp4', size: 1024, match: true, re_name: '测试剧.S01E01.mp4', fid: 'f1' },
      { name: 'S01E02.mp4', size: 2048, match: true, exists: '测试剧.S01E02.mp4', fid: 'f2' },
      { name: 'readme.txt', size: 100, match: false, fid: 'f3' },
      { name: 'Season 1', dir: true, match: true, fid: 'dir9' },
      { name: 'S01E03.mp4', size: 4096, match: true, re_name: '测试剧.S01E03.mp4', fid: 'f4' },
    ],
  };
  let err = null;
  try { sb.renderPreview(sample, 0); } catch (e) { err = e; }
  check('renderPreview 不抛异常', !err, err && err.stack);
  if (err) return;
  const html = sb.document.getElementById('modalBody').innerHTML;
  check('缺失预设警告条渲染（pv-warn）', html.indexOf('pv-warn') >= 0 && html.indexOf('$TV_MAGIC') >= 0);
  check('匹配规则说明：任务表达式徽章', html.indexOf('pv-rule') >= 0 && html.indexOf('pv-badge') >= 0);
  check('匹配规则说明：魔法正则展开式徽章', html.indexOf('pv-badge magic') >= 0);
  check('面包屑：分享根目录锚点（data-fid="0"）', html.indexOf('分享根目录') >= 0 && html.indexOf('data-fid="0"') >= 0);
  check('面包屑：中间层级可点击（data-fid="d1"）', html.indexOf('data-fid="d1"') >= 0 && html.indexOf('目录A') >= 0);
  check('面包屑：当前层级加粗（pv-cur 目录B）', html.indexOf('pv-cur') >= 0 && html.indexOf('目录B') >= 0);
  check('当前目录 ≠ 链接指向目录时出现差异提示', html.indexOf('与分享链接指向的目录不同') >= 0);
  check('统计数字块含“命中转存 4”', html.indexOf('pv-stat ok') >= 0 && html.indexOf('命中转存 <b>4</b>') >= 0);
  check('统计数字块含“重名跳过 1”', html.indexOf('重名跳过 <b>1</b>') >= 0);
  check('统计数字块含“不转存 1”', html.indexOf('不转存 <b>1</b>') >= 0);
  check('保存目录信息面板已展示（pv-dir + 路径 + 已有条目数）',
    html.indexOf('pv-dir') >= 0 && html.indexOf('/影视/测试剧') >= 0
    && html.indexOf('目录内已有 2 个条目') >= 0);
  check('结果标签：转存/跳过/目录/不转存 齐全',
    html.indexOf('pv-res ok') >= 0 && html.indexOf('pv-res skip') >= 0
    && html.indexOf('pv-res dir') >= 0 && html.indexOf('pv-res no') >= 0);
  check('改名结果展示（测试剧.S01E01.mp4）', html.indexOf('测试剧.S01E01.mp4') >= 0);
  check('未命中行带 dim 弱化', html.indexOf('class="dim"') >= 0);
  check('文件夹行可点击进入（data-fid 导航）', html.indexOf('pv-folder') >= 0 && html.indexOf('data-fid="dir9"') >= 0);
  check('含使用说明脚注（{I} 占位）', html.indexOf('{I}') >= 0);
  check('导航函数存在（pvNavEl）', typeof sb.pvNavEl === 'function');
  /* 回到链接指向的目录：无差异提示 */
  sample.fid = sample.link_fid;
  sb.renderPreview(sample, 0);
  const html2 = sb.document.getElementById('modalBody').innerHTML;
  check('当前目录 = 链接指向目录时无差异提示', html2.indexOf('与分享链接指向的目录不同') < 0);
  /* “已存在”展示优先级：新中结名 exists_full（含扩展名完整文件名）优先，
   * 旧中继仅有去扩展名主干 exists → 回退展示，不崩溃 */
  sample.list[1].exists_full = '测试剧.S01E02.1080p.mp4';
  sb.renderPreview(sample, 0);
  const html3 = sb.document.getElementById('modalBody').innerHTML;
  check('重名展示：有 exists_full → 展示完整文件名（含扩展名）',
    html3.indexOf('已有同名：测试剧.S01E02.1080p.mp4') >= 0,
    html3.slice(html3.indexOf('已有同名'), html3.indexOf('已有同名') + 60));
  check('重名展示：exists_full 存在时不再展示去扩展名主干',
    html3.indexOf('已有同名：测试剧.S01E02.mp4') < 0);
  delete sample.list[1].exists_full; // 还原为旧中继格式
  sb.renderPreview(sample, 0);
  const html4 = sb.document.getElementById('modalBody').innerHTML;
  check('重名展示：仅 exists（旧格式）→ 回退展示 exists 值',
    html4.indexOf('已有同名：测试剧.S01E02.mp4') >= 0,
    html4.slice(html4.indexOf('已有同名'), html4.indexOf('已有同名') + 60));
}

/* 用例 9：buildConfig() 必须把内置预设随 magic_regex 下发。
 * 2026-12-25 核心事故：预设只在用户输入时自动注册，从青龙读回的任务
 * 不触发注册 → 推送的配置 magic_regex 为空 → 引擎把 $TV_MAGIC 当普通
 * 正则 → 每次运行转存 0 个文件。对齐原版：预设始终写在配置里。 */
function test9_presetDispatch() {
  console.log('[用例9] buildConfig 内置预设随 magic_regex 下发');
  const sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist[0].pattern = '$TV_MAGIC';
  const cfg = sb.buildConfig();
  check('magic_regex 已写入配置（不再依赖输入框触发注册）',
    !!(cfg.magic_regex && cfg.magic_regex['$TV_MAGIC']),
    '当前 magic_regex=' + JSON.stringify(cfg.magic_regex || null));
  if (!cfg.magic_regex || !cfg.magic_regex['$TV_MAGIC']) return; // 红灯时提前结束
  check('$TV_MAGIC 定义与页面预设一致',
    cfg.magic_regex['$TV_MAGIC'].pattern === sb.PRESETS['$TV_MAGIC'].pattern
      && cfg.magic_regex['$TV_MAGIC'].replace === sb.PRESETS['$TV_MAGIC'].replace);
  check('四个内置预设全部下发',
    Object.keys(sb.PRESETS).every(function (k) { return !!cfg.magic_regex[k]; }));
  sb.state.magic_regex['$MY'] = { pattern: 'a.mp4', replace: 'b.mp4' };
  check('自定义魔法正则保留', !!sb.buildConfig().magic_regex['$MY']);
  sb.state.magic_regex['$TV_MAGIC'] = { pattern: '自定义', replace: 'r' };
  check('自定义同名项可覆盖内置预设',
    sb.buildConfig().magic_regex['$TV_MAGIC'].pattern === '自定义');
}

/* 用例 10：读取/导入时过滤与内置一致的预设（推送时自动补齐，回环安全） */
function test10_readFilterPresets() {
  console.log('[用例10] 读取配置过滤内置预设');
  const sb = loadPage();
  sb.applyConfigToForm({
    cookie: ['__uid=1'],
    tasklist: [{ taskname: '剧', shareurl: 'https://pan.quark.cn/s/a', savepath: '/x' }],
    magic_regex: {
      '$TV_MAGIC': JSON.parse(JSON.stringify(sb.PRESETS['$TV_MAGIC'])),
      '$MY_RULE': { pattern: 'a', replace: 'b' },
    },
  });
  check('与内置一致的预设不进表单卡片（推送时自动带上）',
    !sb.state.magic_regex['$TV_MAGIC'],
    'state.magic_regex=' + JSON.stringify(sb.state.magic_regex));
  check('自定义正则保留',
    !!(sb.state.magic_regex['$MY_RULE'] && sb.state.magic_regex['$MY_RULE'].pattern === 'a'));
  sb.applyConfigToForm({ tasklist: [], magic_regex: { '$TV': { pattern: '自定义', replace: 'r' } } });
  check('同名但内容不同的自定义项保留（覆盖内置）',
    !!(sb.state.magic_regex['$TV'] && sb.state.magic_regex['$TV'].pattern === '自定义'));
  check('回环安全：过滤后再推送，预设自动补齐且自定义覆盖生效', (() => {
    const cfg = sb.buildConfig();
    return !!(cfg.magic_regex['$TV_MAGIC']
      && cfg.magic_regex['$TV'] && cfg.magic_regex['$TV'].pattern === '自定义');
  })());
}

/* 用例 11：previewTask 预览请求体必须合并内置预设。
 * 2026-12-25 误报事故：用例 10 让导入配置把与内置一致的预设过滤出表单
 * （推送时 buildConfig 会自动补齐，有用例 9 守卫），但预览请求只传
 * state.magic_regex，内置预设缺席 → 中继警告“$TV_MAGIC 未定义”且按
 * 普通正则匹配。预览路径此前无人看守：本用例 mock fetch 截获
 * /quark/preview 请求体做断言。 */
async function test11_previewBodyMergesPresets() {
  console.log('[用例11] 预览请求体合并内置预设（previewTask/pvFetch）');
  const sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist[0].pattern = '$TV_MAGIC';
  sb.state.magic_regex['$MY'] = { pattern: 'x.mp4', replace: 'y.mp4' };
  let captured = null;
  sb.fetch = function (url, opts) {
    captured = { url: url, method: opts && opts.method, body: JSON.parse((opts && opts.body) || '{}') };
    return Promise.resolve({ json: function () { return Promise.resolve({ ok: false, message: 'mock' }); } });
  };
  let err = null;
  try { await sb.previewTask(0); } catch (e) { err = e; }
  check('previewTask 正常完成（不抛异常）', !err, err && err.stack);
  if (!captured) {
    check('已捕获 /quark/preview 请求', false, '没有任何 fetch 调用被捕获——测试设施失效');
    return;
  }
  check('请求发往 /quark/preview 且为 POST',
    captured.url === '/quark/preview' && captured.method === 'POST',
    'url=' + captured.url + ' method=' + captured.method);
  const mr = (captured.body || {}).magic_regex || {};
  check('请求体 magic_regex 含内置预设 $TV_MAGIC（本次事故的拦截点）', !!mr['$TV_MAGIC'],
    'magic_regex=' + JSON.stringify(mr));
  check('$TV_MAGIC 内容与页面预设一致',
    !!(mr['$TV_MAGIC']
      && mr['$TV_MAGIC'].pattern === sb.PRESETS['$TV_MAGIC'].pattern
      && mr['$TV_MAGIC'].replace === sb.PRESETS['$TV_MAGIC'].replace));
  check('全部内置预设随预览请求下发',
    Object.keys(sb.PRESETS).every(function (k) { return !!mr[k]; }));
  check('自定义魔法正则随预览请求下发',
    !!(mr['$MY'] && mr['$MY'].pattern === 'x.mp4'));
  check('请求体携带分享链接与任务',
    !!(captured.body.shareurl && captured.body.task
      && captured.body.task.pattern === '$TV_MAGIC'));
}

/* 用例 12：单任务执行的纯逻辑——独立配置构建、专用任务名、命令推导。
 * 2026-12-26 新增功能：同脚本不同任务列表（独立 single_* 配置 + 专用手动
 * 任务），对齐原版单任务语义（剥离 runweek/enddate）。runTask 的青龙 API
 * 编排（创建/禁用/触发/轮询日志）依赖真实青龙，不在沙箱覆盖范围。 */
async function test12_singleRunHelpers() {
  console.log('[用例12] 单任务执行：独立配置构建/命令推导');
  const sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist[0].runweek = [1, 2, 3, 4, 5, 6, 7];
  sb.state.tasklist[0].enddate = '2020-01-01';
  const c = { file: 'quark_config.json', cron: '夸克自动转存' };
  check('独立配置文件名 = single_ + 主配置名',
    sb.singleCfgName(c) === 'single_quark_config.json');
  check('专用任务名 = 主任务名 + -单任务',
    sb.singleCronName(c) === '夸克自动转存-单任务');
  check('命令推导：主命令含主配置名 → 整体替换',
    sb.deriveSingleCommand('task quark_auto_save.py quark_config.json', c)
      === 'task quark_auto_save.py single_quark_config.json');
  check('命令推导：主命令无参数 → 追加单任务配置',
    sb.deriveSingleCommand('python3 /ql/data/scripts/x/quark_auto_save.py', c)
      === 'python3 /ql/data/scripts/x/quark_auto_save.py single_quark_config.json');
  check('命令推导：空命令返回空串', sb.deriveSingleCommand('', c) === '');
  check('命令推导：多余空白归一',
    sb.deriveSingleCommand('  task   a.py   quark_config.json  ', c)
      === 'task a.py single_quark_config.json');
  const cfg = sb.buildSingleConfig(0);
  check('单任务配置 tasklist 只含目标任务',
    !!cfg && Array.isArray(cfg.tasklist) && cfg.tasklist.length === 1
      && cfg.tasklist[0].taskname === '测试剧');
  check('剥离 runweek/enddate（手动执行不受排期限制，对齐原版）',
    !!cfg && cfg.tasklist[0] && cfg.tasklist[0].runweek === undefined
      && cfg.tasklist[0].enddate === undefined,
    'task=' + JSON.stringify(cfg && cfg.tasklist && cfg.tasklist[0]));
  check('单任务配置仍合并内置预设（$TV_MAGIC 随行）',
    !!cfg && !!cfg.magic_regex && !!cfg.magic_regex['$TV_MAGIC']);
  check('单任务配置携带 cookie', !!cfg && Array.isArray(cfg.cookie) && cfg.cookie.length === 1);
}

/* 用例 13：定时任务管理纯逻辑 —— 校验/归一化/主任务识别/时间格式化、
 * PUT 请求体构建、renderCronList 渲染要点。cronRefresh/cronSave 等编排
 * 依赖真实青龙 API（getToken/api 透传），不在沙箱覆盖范围。 */
function test13_cronManagement() {
  console.log('[用例13] 定时任务管理：校验/归一化/渲染纯逻辑');
  const sb = loadPage();

  /* validateCronExpr */
  check('合法表达式 */30 * * * * 通过',
    sb.validateCronExpr('*/30 * * * *').ok === true);
  check('合法表达式 0 8 * * * 通过',
    sb.validateCronExpr('0 8 * * *').ok === true);
  check('CRON_TEMPLATES 全部模板表达式通过校验',
    sb.CRON_TEMPLATES.every(function (p) { return sb.validateCronExpr(p.expr).ok === true; }),
    'templates=' + JSON.stringify(sb.CRON_TEMPLATES));
  const empty = sb.validateCronExpr('');
  check('空串拒绝且提示含中文原因',
    empty.ok === false && /[\u4e00-\u9fff]/.test(empty.msg),
    JSON.stringify(empty));
  const four = sb.validateCronExpr('0 8 * *');
  check('4 段拒绝且提示段数', four.ok === false && four.msg.indexOf('4') >= 0, JSON.stringify(four));
  const six = sb.validateCronExpr('0 8 * * * *');
  check('6 段拒绝', six.ok === false, JSON.stringify(six));
  const bad = sb.validateCronExpr('0 8 * * *!');
  check('含非法字符（!）拒绝且提示中文原因',
    bad.ok === false && /[\u4e00-\u9fff]/.test(bad.msg), JSON.stringify(bad));

  /* cronNormalizeList */
  const arr = [{ id: 1 }, { id: 2 }];
  check('data 为数组 → 原样返回',
    sb.cronNormalizeList({ data: arr }) === arr);
  check('data.data 嵌套结构 → 返回内层数组',
    sb.cronNormalizeList({ data: { data: arr } }).length === 2);
  check('其他结构 → 返回空数组',
    Array.isArray(sb.cronNormalizeList({})) && sb.cronNormalizeList({}).length === 0
      && sb.cronNormalizeList(null).length === 0);

  /* cronIsMain */
  check('主任务命中（名称包含主名）',
    sb.cronIsMain('夸克自动转存-单任务', '夸克自动转存') === true);
  check('不包含主名 → 不命中',
    sb.cronIsMain('别的任务', '夸克自动转存') === false);
  check('主名为空 → 不命中',
    sb.cronIsMain('任意任务', '') === false);

  /* fmtCronTime */
  const tstr = sb.fmtCronTime(1766000000000);
  check('毫秒时间戳 → 非空字符串（非 —）',
    typeof tstr === 'string' && tstr && tstr !== '—', String(tstr));
  check('0 → 显示 —', sb.fmtCronTime(0) === '—');
  check('undefined → 显示 —', sb.fmtCronTime(undefined) === '—');

  /* buildCronUpdateBody */
  const body = sb.buildCronUpdateBody(
    { id: 7, name: '任务A', command: 'task a.py' }, '  0 8 * * *  ');
  check('PUT 请求体字段完整（id/name/command/schedule）',
    body.id === 7 && body.name === '任务A' && body.command === 'task a.py'
      && body.schedule === '0 8 * * *',
    JSON.stringify(body));
  const body2 = sb.buildCronUpdateBody({ id: 8 }, '  x  ');
  check('name/command 为空时给空串，schedule 仍 trim',
    body2.name === '' && body2.command === '' && body2.schedule === 'x',
    JSON.stringify(body2));

  /* renderCronList */
  const mainName = '夸克自动转存';
  const emptyHtml = sb.renderCronList([], mainName);
  check('空列表渲染“没有带 quark 标签的任务”提示（含新建引导）',
    emptyHtml.indexOf('没有带「quark」标签的任务') >= 0 && emptyHtml.indexOf('新建') >= 0,
    JSON.stringify(emptyHtml));
  const list = [
    { id: 1, name: mainName, status: 0, schedule: '0 8 * * *', command: 'task a.py' },
    { id: 2, name: '其他任务', status: 1, schedule: '*/30 * * * *' },
    { id: 3, name: '<x>注入测试', status: 0, schedule: '0 * * * *' },
  ];
  let err = null, html = '';
  try { html = sb.renderCronList(list, mainName); } catch (e) { err = e; }
  check('renderCronList 不抛异常', !err, err && err.stack);
  if (err) return;
  const firstRow = html.slice(html.indexOf('<div class="cron-row'), html.indexOf('<div class="cron-row', 30) < 0
    ? html.length : html.indexOf('<div class="cron-row', 30));
  check('主任务行：⭐ 标记 + 主任务徽章 + cron-main class',
    firstRow.indexOf('⭐') >= 0 && firstRow.indexOf('主任务</span>') >= 0
      && firstRow.indexOf('cron-main') >= 0,
    firstRow.slice(0, 300));
  check('主任务行：非主任务无 ⭐（第 2 项不含高亮）',
    (function () {
      const rows = html.split('<div class="cron-row');
      return rows.length >= 3 && rows[2].indexOf('⭐') < 0 && rows[2].indexOf('cron-main') < 0;
    })());
  check('status=0 → 启用中徽章（badge 无 warn）',
    firstRow.indexOf('class="badge">启用中</span>') >= 0);
  check('status!=0 → 已停用徽章（badge warn）',
    html.indexOf('class="badge warn">已停用</span>') >= 0);
  check('schedule 显示在 <code> 中',
    html.indexOf('<code>0 8 * * *</code>') >= 0 && html.indexOf('<code>*/30 * * * *</code>') >= 0);
  check('模板下拉 option 数 = 每行 CRON_TEMPLATES 数量（+1 占位项）',
    html.split('<option').length - 1 === (sb.CRON_TEMPLATES.length + 1) * list.length,
    'option 总数=' + (html.split('<option').length - 1)
      + ' 期望=' + ((sb.CRON_TEMPLATES.length + 1) * list.length));
  check('每个模板 expr 均作为 option value',
    sb.CRON_TEMPLATES.every(function (p) { return html.indexOf('value="' + p.expr + '"') >= 0; }));
  check('编辑输入框 id="cronExpr"+序号 且 value 为当前 schedule',
    html.indexOf('id="cronExpr0"') >= 0 && html.indexOf('id="cronExpr1"') >= 0
      && html.indexOf('value="0 8 * * *"') >= 0);
  check('三个操作按钮 onclick 均带序号参数',
    html.indexOf('onclick="cronEdit(0)"') >= 0 && html.indexOf('onclick="cronToggle(1)"') >= 0
      && html.indexOf('onclick="cronRunOnce(2)"') >= 0);
  check('任务名 <x 注入处被转义（&lt;x&gt;，无原始标签注入）',
    html.indexOf('&lt;x&gt;注入测试') >= 0 && html.indexOf('<x>') < 0,
    'html 含 <x> ? ' + (html.indexOf('<x>') >= 0));
}

/* 用例 14：新建主任务与标签过滤 —— labels/tags 标签判定/过滤、
 * cronIsEnabled 启停判定、新建请求体构建、POST /crons extra 附加字段
 * （{labels}/{tags}/null 三级降级）。cronCreate 的降级链依赖 getToken/api
 * 真实网络路径与青龙行为，不在沙箱覆盖范围。 */
async function test14_cronCreateAndTagFilter() {
  console.log('[用例14] 新建主任务与标签过滤');
  const sb = loadPage();

  /* QAS_CRON_TAG 常量 */
  check('标签常量 QAS_CRON_TAG = "quark"', sb.QAS_CRON_TAG === 'quark',
    '实际=' + JSON.stringify(sb.QAS_CRON_TAG));

  /* cronHasQasTag：labels 优先（2026-12-27 实测本实例形态），tags 回退 */
  check('labels 为数组 ["quark"] → 命中（本实例真实形态）',
    sb.cronHasQasTag({ labels: ['quark'] }) === true);
  check('labels 为数组含多值 ["quark","x"] / ["ChinaMNOs","quark"] → 命中',
    sb.cronHasQasTag({ labels: ['quark', 'x'] }) === true
      && sb.cronHasQasTag({ labels: ['ChinaMNOs', 'quark'] }) === true);
  check('labels 为字符串 "quark" / "a,quark" → 命中',
    sb.cronHasQasTag({ labels: 'quark' }) === true
      && sb.cronHasQasTag({ labels: 'a,quark' }) === true);
  check('labels 不含 quark（["ChinaMNOs"]）→ 不命中',
    sb.cronHasQasTag({ labels: ['ChinaMNOs'] }) === false);
  check('labels 为非法类型（数字）→ 不命中且不抛异常',
    (() => { try { return sb.cronHasQasTag({ labels: 123 }) === false; } catch (e) { return false; } })());
  check('labels 与 tags 同时存在时任一命中即 true',
    sb.cronHasQasTag({ labels: ['x'], tags: ['quark'] }) === true
      && sb.cronHasQasTag({ labels: ['quark'], tags: ['y'] }) === true);
  check('labels 与 tags 都不含 quark → 不命中',
    sb.cronHasQasTag({ labels: ['x'], tags: ['y'] }) === false);
  check('tags 回退：数组 ["quark"] → 命中',
    sb.cronHasQasTag({ tags: ['quark'] }) === true);
  check('tags 回退：字符串 "quark" / "quark xxx" / "a,quark" → 均命中',
    sb.cronHasQasTag({ tags: 'quark' }) === true
      && sb.cronHasQasTag({ tags: 'quark xxx' }) === true
      && sb.cronHasQasTag({ tags: 'a,quark' }) === true);
  check('tags 为 null/undefined/空数组/不含 quark、t 为 null → 均不命中',
    sb.cronHasQasTag({ tags: null }) === false
      && sb.cronHasQasTag({ tags: undefined }) === false
      && sb.cronHasQasTag({ tags: [] }) === false
      && sb.cronHasQasTag({ tags: ['别的'] }) === false
      && sb.cronHasQasTag(null) === false
      && sb.cronHasQasTag(undefined) === false);

  /* cronIsEnabled：isDisabled 优先（本实例真实字段），status 回退 */
  check('isDisabled=0 且 status=1 → 启用中（本实例主任务真实形态：status 另有含义）',
    sb.cronIsEnabled({ isDisabled: 0, status: 1 }) === true);
  check('isDisabled=1 → 已停用',
    sb.cronIsEnabled({ isDisabled: 1 }) === false);
  check('isDisabled="0"（字符串数字）→ 启用中',
    sb.cronIsEnabled({ isDisabled: '0' }) === true);
  check('无 isDisabled 时回退 status：status=0 → 启用中，status=1 → 已停用',
    sb.cronIsEnabled({ status: 0 }) === true && sb.cronIsEnabled({ status: 1 }) === false);
  check('空对象 / null → 不启用',
    sb.cronIsEnabled({}) === false && sb.cronIsEnabled(null) === false);

  /* cronFilterRelated：严格过滤 */
  const mixed = [
    { name: 'A', labels: ['quark'] },
    { name: 'B', labels: 'quark xxx' },
    { name: 'C', tags: ['quark'] },
    { name: 'D', tags: ['other'] },
    { name: 'E' },
  ];
  const kept = sb.cronFilterRelated(mixed);
  check('过滤只保留带 quark 标签的项（labels A/B 与 tags C 保留，D、E 剔除）',
    kept.length === 3 && kept[0].name === 'A' && kept[1].name === 'B' && kept[2].name === 'C',
    'kept=' + JSON.stringify(kept.map(function (t) { return t.name; })));
  check('非数组入参 → 返回空数组',
    Array.isArray(sb.cronFilterRelated(null)) && sb.cronFilterRelated(null).length === 0
      && sb.cronFilterRelated(undefined).length === 0);

  /* buildCronCreateBody */
  const c = { cron: '夸克自动转存', path: 'my-scripts' };
  const b1 = sb.buildCronCreateBody('  主任务  ', '  0 8 * * *  ', '  task x.py  ', c);
  check('新建请求体字段完整且三项 trim',
    b1.name === '主任务' && b1.schedule === '0 8 * * *' && b1.command === 'task x.py',
    JSON.stringify(b1));
  check('新建请求体只有 name/command/schedule 三键（标签字段由 cronPostCreate 按降级链拼）',
    Object.keys(b1).sort().join(',') === 'command,name,schedule',
    'keys=' + Object.keys(b1).join(','));
  const b2 = sb.buildCronCreateBody('', '', '', c);
  check('name 留空 → 取主任务名（c.cron）', b2.name === '夸克自动转存', JSON.stringify(b2));
  check('command 留空 → 取默认命令 task <配置目录>/quark_auto_save.py',
    b2.command === 'task my-scripts/quark_auto_save.py', JSON.stringify(b2.command));
  const b3 = sb.buildCronCreateBody('', '', '', { cron: '名', path: '' });
  check('path 缺省 → 默认目录 quark-auto-save-ql',
    b3.command === 'task quark-auto-save-ql/quark_auto_save.py', JSON.stringify(b3.command));

  /* cronPostCreate：mock fetch 截获请求，验证 extra 附加字段三级降级 */
  let captured = null;
  sb.fetch = function (url, opts) {
    captured = {
      url: url, method: opts && opts.method,
      headers: (opts && opts.headers) || {},
      body: JSON.parse((opts && opts.body) || '{}'),
    };
    return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ code: 200 }); } });
  };
  const orig = { name: '任务A', command: 'task a.py', schedule: '0 8 * * *' };
  let err = null;
  try { await sb.cronPostCreate(null, orig, { labels: [sb.QAS_CRON_TAG] }); } catch (e) { err = e; }
  check('cronPostCreate 正常完成（不抛异常）', !err, err && err.stack);
  if (!captured) {
    check('已捕获 /ql/crons 请求', false, '没有任何 fetch 调用被捕获——测试设施失效');
    return;
  }
  check('请求发往 /ql/crons 且为 POST',
    captured.url === '/ql/crons' && captured.method === 'POST',
    'url=' + captured.url + ' method=' + captured.method);
  check('extra={labels:["quark"]} → 出站 body.labels 为数组（本实例真实形态）',
    Array.isArray(captured.body.labels) && captured.body.labels.length === 1
      && captured.body.labels[0] === 'quark'
      && !('tags' in captured.body),
    JSON.stringify(captured.body));
  await sb.cronPostCreate(null, orig, { tags: [sb.QAS_CRON_TAG] });
  check('extra={tags:["quark"]} → 出站 body.tags 为数组（旧版本降级形态）',
    Array.isArray(captured.body.tags) && captured.body.tags.length === 1
      && captured.body.tags[0] === 'quark'
      && !('labels' in captured.body),
    JSON.stringify(captured.body));
  await sb.cronPostCreate(null, orig, null);
  check('extra=null → 出站 body 不带任何标签字段（最终降级）',
    !('labels' in captured.body) && !('tags' in captured.body),
    JSON.stringify(captured.body));
  check('原 body 不被原地修改（未被 extra 污染、仍为三键）',
    !('labels' in orig) && !('tags' in orig) && Object.keys(orig).length === 3,
    JSON.stringify(orig));

  /* cronTplOptionsHtml：模板下拉选项（不含 select 本身） */
  const optsHtml = sb.cronTplOptionsHtml();
  check('模板选项含每个 CRON_TEMPLATES 的 expr 与 label',
    sb.CRON_TEMPLATES.every(function (p) {
      return optsHtml.indexOf('value="' + p.expr + '"') >= 0 && optsHtml.indexOf(p.label) >= 0;
    }), optsHtml);
  check('模板选项不含 <select> 本身（由调用方包裹）', optsHtml.indexOf('<select') < 0);

  /* cronTpl：模板选中写入输入框 */
  sb.document.getElementById('cronNewSchedule').value = '';
  sb.cronTpl(-1, '0 8 * * *');
  check('i<0 → 写入新建表单输入框（cronNewSchedule）',
    sb.document.getElementById('cronNewSchedule').value === '0 8 * * *');
  sb.document.getElementById('cronExpr0').value = '';
  sb.cronTpl(0, '*/30 * * * *');
  check('i>=0 → 写入列表行编辑框（cronExpr0）',
    sb.document.getElementById('cronExpr0').value === '*/30 * * * *');
  sb.document.getElementById('cronNewSchedule').value = 'KEEP_NEW';
  sb.document.getElementById('cronExpr0').value = 'KEEP_ROW';
  sb.cronTpl(-1, '');
  sb.cronTpl(0, '');
  check('expr 为空串 → 不动任何元素（两个输入框原值保留）',
    sb.document.getElementById('cronNewSchedule').value === 'KEEP_NEW'
      && sb.document.getElementById('cronExpr0').value === 'KEEP_ROW');

  /* cronAutoCommand：按当前「配置目录」实时推导运行命令 */
  sb.document.getElementById('cronNewCommand').value = '';
  sb.document.getElementById('qlPath').value = 'my-ql-dir';
  sb.cronAutoCommand();
  check('自动适配：命令 = task <配置目录>/quark_auto_save.py',
    sb.document.getElementById('cronNewCommand').value === 'task my-ql-dir/quark_auto_save.py',
    '实际=' + sb.document.getElementById('cronNewCommand').value);
  sb.document.getElementById('qlPath').value = '  ';
  sb.cronAutoCommand();
  check('自动适配：配置目录留空 → 回落默认 quark-auto-save-ql',
    sb.document.getElementById('cronNewCommand').value === 'task quark-auto-save-ql/quark_auto_save.py',
    '实际=' + sb.document.getElementById('cronNewCommand').value);

  /* cronCreateToggle：新建表单默认收起，点击展开/再点收起 */
  const box = sb.document.getElementById('cronCreateBox');
  box.style.display = '';
  sb.cronCreateToggle();
  check('新建表单首次切换 → 展开（display:block）', box.style.display === 'block');
  sb.cronCreateToggle();
  check('新建表单再次切换 → 收起（display:none）', box.style.display === 'none');

  /* renderCronList 启停徽章：isDisabled 优先（status 另有含义不能当启停用） */
  const enHtml = sb.renderCronList(
    [{ name: '主任务A', isDisabled: 0, status: 1, schedule: '0 8 * * *' }], '主任务A');
  check('isDisabled=0 且 status=1 → 渲染“启用中”徽章（本实例真实形态）',
    enHtml.indexOf('class="badge">启用中</span>') >= 0
      && enHtml.indexOf('已停用') < 0, enHtml.slice(0, 400));
  const disHtml = sb.renderCronList(
    [{ name: '任务B', isDisabled: 1, schedule: '0 8 * * *' }], '主任务A');
  check('isDisabled=1 → 渲染“已停用”徽章（badge warn）',
    disHtml.indexOf('class="badge warn">已停用</span>') >= 0, disHtml.slice(0, 400));
  const legacyHtml = sb.renderCronList(
    [{ name: '任务C', status: 0, schedule: '0 8 * * *' }], '主任务A');
  check('无 isDisabled 旧版本 → 回退 status=0 渲染“启用中”',
    legacyHtml.indexOf('class="badge">启用中</span>') >= 0
      && legacyHtml.indexOf('class="badge warn">已停用</span>') < 0, legacyHtml.slice(0, 400));

  /* cronDeleteConfirmMsg：删除确认文案区分主任务与普通任务 */
  check('删除确认：主任务文案含警示与任务名',
    sb.cronDeleteConfirmMsg({ name: '夸克自动追更' }, '夸克自动追更').indexOf('是主任务，删除后自动转存将停止') >= 0
      && sb.cronDeleteConfirmMsg({ name: '夸克自动追更' }, '夸克自动追更').indexOf('夸克自动追更') >= 0);
  check('删除确认：普通任务文案为普通询问（无主任务警示）',
    sb.cronDeleteConfirmMsg({ name: '夸克自动追更-单任务' }, '不存在的主任务') === '确定删除任务「夸克自动追更-单任务」？');
  check('删除确认：任务名缺失回落「未命名」',
    sb.cronDeleteConfirmMsg({}, '').indexOf('未命名') >= 0);

  /* renderCronList：删除按钮存在且带序号 */
  const delHtml = sb.renderCronList([{ name: 'A', command: 'c', schedule: '0 8 * * *', isDisabled: 0 }], '');
  check('列表行渲染「删除」按钮（cronDelete + del 样式）',
    delHtml.indexOf('onclick="cronDelete(0)"') >= 0 && delHtml.indexOf('class="del"') >= 0);
}

/* 用例 15：表单交互纯逻辑 —— 连接参数归一、任务增改联动、运行星期、任务级插件、
 * 分享链接失焦补名、HTML 转义与尺寸/复制工具函数 */
async function test15_formInteraction() {
  console.log('[用例15] 表单交互：qlCfg 归一/任务编辑联动/工具函数');
  let sb = loadPage();
  fillQlForm(sb, { base: 'http://x:5700///', path: '  /a/b/  ', file: '', cron: '  主任务  ' });
  sb.document.getElementById('qlRestart').checked = true;
  const q = sb.qlCfg();
  check('qlCfg：地址去尾部斜杠', q.base === 'http://x:5700', JSON.stringify(q.base));
  check('qlCfg：配置目录去首尾斜杠', q.path === 'a/b', JSON.stringify(q.path));
  check('qlCfg：文件名留空回落默认', q.file === 'quark_config.json', JSON.stringify(q.file));
  check('qlCfg：任务名称 trim', q.cron === '主任务', JSON.stringify(q.cron));
  check('qlCfg：重启开关读取', q.restart === true);
  const sb2 = loadPage();
  sb2.loadQlCfg({});
  check('loadQlCfg：空配置给默认目录/文件名/重启开',
    sb2.document.getElementById('qlPath').value === 'quark-auto-save-ql'
      && sb2.document.getElementById('qlFile').value === 'quark_config.json'
      && sb2.document.getElementById('qlRestart').checked === true);

  /* addTask：保存路径继承（TASKNAME 占位） */
  const sb3 = loadPage();
  sb3.state.tasklist.push({ taskname: '剧A', shareurl: 'https://pan.quark.cn/s/x', savepath: '/影视/剧A', pattern: '', replace: '' });
  sb3.addTask();
  check('新任务继承上一任务保存路径（TASKNAME 占位）',
    sb3.state.tasklist[1].savepath === '/影视/TASKNAME', JSON.stringify(sb3.state.tasklist[1]));
  sb3.updTask(1, 'taskname', '剧B');
  check('填任务名后 TASKNAME 占位自动替换',
    sb3.state.tasklist[1].savepath === '/影视/剧B'
      && sb3.document.getElementById('sp1').value === '/影视/剧B',
    JSON.stringify(sb3.state.tasklist[1]));
  const sb4 = loadPage();
  sb4.state.tasklist.push({ taskname: '名', shareurl: 'https://pan.quark.cn/s/x', savepath: '/别的目录', pattern: '', replace: '' });
  sb4.addTask();
  check('无可继承路径时新任务保存路径为空', sb4.state.tasklist[1].savepath === '');
  sb4.updTask(1, 'pattern', '$TV');
  check('pattern 填内置预设 → 自动注册进 magic_regex', !!sb4.state.magic_regex['$TV']);
  sb4.state.tasklist[1].shareurl_ban = '链接已失效';
  sb4.updTask(1, 'shareurl', 'https://pan.quark.cn/s/new');
  check('改分享链接后旧失效状态清除', sb4.state.tasklist[1].shareurl_ban === undefined);

  /* 运行星期勾选 */
  sb4.toggleRunweek(1, 3, true);
  sb4.toggleRunweek(1, 5, true);
  check('勾选星期三/五 → runweek=[3,5]', JSON.stringify(sb4.state.tasklist[1].runweek) === '[3,5]');
  sb4.toggleRunweek(1, 3, false);
  check('取消星期三 → runweek=[5]', JSON.stringify(sb4.state.tasklist[1].runweek) === '[5]');
  sb4.toggleRunweek(1, 5, false);
  check('全部取消 → runweek 字段删除', sb4.state.tasklist[1].runweek === undefined);
  sb4.toggleAllRunweek(1, true);
  check('全选 → runweek=[1..7]', JSON.stringify(sb4.state.tasklist[1].runweek) === '[1,2,3,4,5,6,7]');
  sb4.toggleAllRunweek(1, false);
  check('全不选 → runweek 字段删除', sb4.state.tasklist[1].runweek === undefined);

  /* 任务级插件（addition）输入中间态 */
  sb4.updAddition(1, '{"emby":{"media_id":1}}');
  check('任务插件合法 JSON 存入 addition',
    JSON.stringify(sb4.state.tasklist[1].addition) === '{"emby":{"media_id":1}}');
  sb4.updAddition(1, '{bad json');
  check('任务插件非法中间态不覆盖已存值',
    JSON.stringify(sb4.state.tasklist[1].addition) === '{"emby":{"media_id":1}}');
  sb4.updAddition(1, '');
  check('任务插件清空 → addition 字段删除', sb4.state.tasklist[1].addition === undefined);

  /* 分享链接失焦补名（原版 changeShareurl 逻辑） */
  const sb5 = loadPage();
  sb5.state.tasklist.push({ taskname: '', shareurl: 'https://pan.quark.cn/s/abcdefghijklmnopqrstuvwxyz012345-我的剧集', savepath: '', pattern: '', replace: '' });
  sb5.shareUrlBlur(0);
  check('链接失焦：从链接尾段自动补任务名',
    sb5.state.tasklist[0].taskname === '我的剧集'
      && sb5.document.getElementById('tn0').value === '我的剧集',
    JSON.stringify(sb5.state.tasklist[0].taskname));
  sb5.state.tasklist.push({ taskname: '', shareurl: 'https://pan.quark.cn/s/abc', savepath: '', pattern: '', replace: '' });
  sb5.shareUrlBlur(1);
  check('链接失焦：无名称尾段不补名', sb5.state.tasklist[1].taskname === '');
  sb5.state.tasklist.push({ taskname: '已有名', shareurl: 'https://pan.quark.cn/s/abcdefghijklmnopqrstuvwxyz012345-别的剧', savepath: '', pattern: '', replace: '' });
  sb5.shareUrlBlur(2);
  check('链接失焦：已有任务名不覆盖', sb5.state.tasklist[2].taskname === '已有名');

  /* 工具函数：esc / fmtSize / copyJson / openQl */
  check('esc：HTML 特殊字符全转义',
    sb.esc('<a href="x">&\'') === '&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  check('fmtSize：B/KB/MB/GB 与非法值',
    sb.fmtSize(0) === '0 B' && sb.fmtSize(1023) === '1023 B' && sb.fmtSize(1024) === '1.0 KB'
      && sb.fmtSize(1536) === '1.5 KB' && sb.fmtSize(1048576) === '1.0 MB'
      && sb.fmtSize(1073741824) === '1.0 GB' && sb.fmtSize('abc') === '0 B');
  sb.copyJson();
  check('copyJson：提示已复制到剪贴板',
    sb.document.getElementById('outStatus').textContent === '已复制到剪贴板');
  sb2.openQl();
  check('openQl：未填地址 → 弹“请先填青龙地址”', lastDialogMsg(sb2) === '请先填青龙地址');
  let opened = null;
  sb2.open = function (u) { opened = u; };
  sb2.document.getElementById('qlBase').value = 'http://ql:5700';
  sb2.openQl();
  check('openQl：已填地址 → 新窗口打开青龙', opened === 'http://ql:5700');
}

/* 用例 16：账号 Cookie 管理 —— 增删改/渲染徽章/内容转义/多行拆分 */
async function test16_cookieManagement() {
  console.log('[用例16] 账号 Cookie：增删改/渲染/多行拆分');
  let sb = loadPage();
  sb.state.cookies.push('ckA', 'ckB');
  sb.renderCookies();
  const html = sb.document.getElementById('ckList').innerHTML;
  check('第 1 个账号标“执行转存”徽章', html.indexOf('第 1 个账号') >= 0 && html.indexOf('执行转存') >= 0);
  check('其余账号标“仅签到”徽章', html.indexOf('仅签到') >= 0);
  check('账号数徽章 = 2', String(sb.document.getElementById('ckCount').textContent) === '2');
  sb.addCookie();
  check('添加账号 → cookies 长度 3', sb.state.cookies.length === 3);
  sb.updCookie(2, 'ckC');
  check('编辑账号内容生效', sb.state.cookies[2] === 'ckC');
  /* 删除账号现在先弹确认框（danger 红条）：取消保留、确认删除 */
  const delCk = sb.delCookie(2);
  await answerDialog(sb, false);
  await delCk;
  check('删除确认弹窗弹出（含删除警示）', lastDialogMsg(sb).indexOf('删除这个账号') >= 0);
  check('删除确认：取消 → 账号保留', sb.state.cookies.length === 3);
  const delCk2 = sb.delCookie(2);
  await answerDialog(sb, true);
  await delCk2;
  check('删除账号 → cookies 长度 2', sb.state.cookies.length === 2);

  /* cookie 内容转义（防 HTML 注入） */
  const sb2 = loadPage();
  sb2.state.cookies.push('<script>alert(1)</script>');
  sb2.renderCookies();
  const h2 = sb2.document.getElementById('ckList').innerHTML;
  check('cookie 内容 HTML 转义（无 <script> 注入）',
    h2.indexOf('<script>') < 0 && h2.indexOf('&lt;script&gt;') >= 0, h2.slice(0, 200));

  /* splitCookie：多行拆分 / __uid 分段 / 取消 */
  const sb3 = loadPage();
  sb3.prompt = function () { return '__uid=1; a\n\n__uid=2; b'; };
  sb3.splitCookie();
  check('多行拆分为 2 个账号（空行忽略）',
    sb3.state.cookies.length === 2 && sb3.state.cookies[0] === '__uid=1; a',
    JSON.stringify(sb3.state.cookies));
  const sb4 = loadPage();
  sb4.state.cookies.push('  '); // 已有空账号
  sb4.prompt = function () { return '__uid=1; x __uid=2; y'; };
  sb4.splitCookie();
  check('单行整段粘贴按 __uid 分段（空账号先清掉）',
    sb4.state.cookies.length === 2 && sb4.state.cookies[0] === '__uid=1; x' && sb4.state.cookies[1] === '__uid=2; y',
    JSON.stringify(sb4.state.cookies));
  sb4.prompt = function () { return null; };
  sb4.splitCookie();
  check('取消粘贴 → 账号列表不变', sb4.state.cookies.length === 2);
}

/* 用例 17：导入 / 清空 / 任务复制 / push_config 回填回环 */
async function test17_importResetCopy() {
  console.log('[用例17] 导入/清空/任务复制');
  let sb = loadPage();
  sb.importJson();
  check('导入：空内容 → 提示先粘贴',
    sb.document.getElementById('importHelp').textContent === '请先粘贴配置内容');
  sb.document.getElementById('importBox').value = '不是 JSON';
  sb.importJson();
  check('导入：非法 JSON → 提示解析失败',
    sb.document.getElementById('importHelp').textContent.indexOf('JSON 解析失败') >= 0);
  /* 边界：合法但非对象的 JSON（数组/字符串）→ 拦截并提示“配置应为一个 JSON 对象”，
   * 不再误导性地提示“已导入到表单”（修复后表单也确实保持为空） */
  sb.document.getElementById('importBox').value = '[1,2]';
  let err = null;
  try { sb.importJson(); } catch (e) { err = e; }
  check('导入：数组 JSON 不抛异常', !err, err && err.stack);
  check('导入：数组 JSON → 提示“配置应为一个 JSON 对象”',
    sb.document.getElementById('importHelp').textContent === '配置应为一个 JSON 对象',
    sb.document.getElementById('importHelp').textContent);
  check('导入：数组 JSON → 状态栏不误报“已导入到表单”',
    sb.document.getElementById('qlStatus').textContent !== '已导入到表单'
      && sb.state.tasklist.length === 0,
    sb.document.getElementById('qlStatus').textContent);
  sb.document.getElementById('importBox').value = '"hello"';
  sb.importJson();
  check('导入：字符串 JSON → 同样提示“配置应为一个 JSON 对象”',
    sb.document.getElementById('importHelp').textContent === '配置应为一个 JSON 对象'
      && sb.state.tasklist.length === 0,
    sb.document.getElementById('importHelp').textContent);
  sb.document.getElementById('importBox').value = JSON.stringify({
    cookie: ['a'],
    tasklist: [{ taskname: '导入剧', shareurl: 'https://pan.quark.cn/s/a', savepath: '/x' }],
    source: 'x', crontab: 'y', webui: true,
  });
  sb.importJson();
  check('导入：合法配置填入表单并提示成功',
    sb.state.tasklist.length === 1 && sb.state.tasklist[0].taskname === '导入剧'
      && sb.document.getElementById('qlStatus').textContent === '已导入到表单');
  /* 清空表单（确认弹窗驱动） */
  sb.resetForm();
  await answerDialog(sb, true);
  check('清空：确认后 cookies/tasklist/magic_regex 全清空',
    sb.state.cookies.length === 0 && sb.state.tasklist.length === 0
      && Object.keys(sb.state.magic_regex).length === 0);
  check('清空：导入框/签到通知一并复位',
    sb.document.getElementById('importBox').value === '' && sb.document.getElementById('signNotify').value === '');

  /* 复制任务：剪贴板内容剥离运行期字段，弹成功提示 */
  const sb2 = loadPage();
  fillCommonForm(sb2);
  sb2.state.tasklist[0].addition = { emby: 1 };
  sb2.state.tasklist[0].shareurl_ban = '已失效';
  let captured = null;
  sb2.navigator = { clipboard: { writeText: function (t) { captured = t; return Promise.resolve(); } } };
  sb2.copyTask(0);
  await flush();
  const cp = captured ? JSON.parse(captured) : null;
  check('复制：剪贴板 JSON 不含 addition/shareurl_ban（运行期字段）',
    !!cp && !('addition' in cp) && !('shareurl_ban' in cp) && cp.taskname === '测试剧', captured);
  check('复制：弹“已复制到剪贴板”提示', lastDialogMsg(sb2).indexOf('已复制到剪贴板') >= 0);

  /* applyConfigToForm：cookie 字符串、push_config 回填与回环 */
  const sb3 = loadPage();
  sb3.applyConfigToForm({
    cookie: '整段cookie',
    push_config: { QUARK_SIGN_NOTIFY: false, QYWX_KEY: 'k1' },
    tasklist: [],
  });
  check('cookie 为字符串 → 转为单账号数组', JSON.stringify(sb3.state.cookies) === '["整段cookie"]');
  check('push_config 回填：签到通知=false', sb3.document.getElementById('signNotify').value === 'false');
  check('push_config 回填：其余渠道进额外推送框',
    sb3.document.getElementById('pushExtra').value.indexOf('QYWX_KEY') >= 0);
  const cfg = sb3.buildConfig();
  check('回环：buildConfig 还原 push_config',
    !!cfg.push_config && cfg.push_config.QUARK_SIGN_NOTIFY === false && cfg.push_config.QYWX_KEY === 'k1');
  sb3.applyConfigToForm({ push_config: { QUARK_SIGN_NOTIFY: true } });
  check('push_config 回填：true 选项', sb3.document.getElementById('signNotify').value === 'true');
  sb3.applyConfigToForm({ push_config: { QUARK_SIGN_NOTIFY: '未知值' } });
  check('push_config 回填：未知值回落默认选项', sb3.document.getElementById('signNotify').value === '');
  check('未知签到通知值不写入配置', sb3.buildConfig().push_config === undefined);
}

/* 用例 18：校验提醒补充（软提醒/硬错误）与 buildConfig 组装规则 */
async function test18_validateAndBuildExtras() {
  console.log('[用例18] 校验提醒补充与 buildConfig 组装规则');
  let sb = loadPage();
  fillCommonForm(sb);
  sb.state.cookies[0] = 'no_uid_cookie';
  let v = sb.validate();
  check('cookie 缺 __uid → 软提醒“只会签到不会转存”',
    v.warnings.indexOf('缺少 __uid') >= 0, JSON.stringify(v.warnings));
  sb.state.tasklist[0].shareurl = 'https://example.com/s/x';
  v = sb.validate();
  check('分享链接非夸克域名 → 软提醒“格式可疑”',
    v.warnings.indexOf('格式可疑') >= 0, JSON.stringify(v.warnings));
  const sb2 = loadPage();
  sb2.state.cookies.push('__uid=1');
  v = sb2.validate();
  check('没有任何任务 → 软提醒“没有有效任务”', v.warnings.indexOf('没有有效任务') >= 0);
  const sb3 = loadPage();
  fillCommonForm(sb3);
  sb3.state.magic_regex['$X'] = { pattern: '([unclosed', replace: '' };
  v = sb3.validate();
  check('自定义魔法正则编译失败 → 硬错误（阻止推送）',
    v.ok === false && v.errors.indexOf('魔法正则 $X 无法编译') >= 0, JSON.stringify(v.errors));
  sb3.document.getElementById('pushExtra').value = '{bad';
  v = sb3.validate();
  check('额外推送渠道非法 JSON → 硬错误',
    v.ok === false && v.errors.indexOf('额外推送渠道不是合法 JSON') >= 0);
  delete sb3.state.magic_regex['$X']; // 前面注入的坏正则是另一条错误来源，单独测过
  sb3.document.getElementById('pushExtra').value = '{"TG_BOT_TOKEN":"t1"}';
  v = sb3.validate();
  check('额外推送渠道合法 JSON → 不再报错', v.ok === true, JSON.stringify(v.errors));
  check('合法推送渠道并入 push_config', sb3.buildConfig().push_config.TG_BOT_TOKEN === 't1');

  /* buildConfig 组装规则 */
  const sb4 = loadPage();
  sb4.state.cookies.push('  ', 'ck', '');
  sb4.state.tasklist.push(
    { taskname: '', shareurl: '', savepath: '' },
    { taskname: '剧', shareurl: 'https://pan.quark.cn/s/a', savepath: '/x',
      shareurl_ban: true, foo: '', bar: [], ignore_extension: false, runweek: [] });
  const cfg = sb4.buildConfig();
  check('cookie 去空白后仅保留有效账号', JSON.stringify(cfg.cookie) === '["ck"]');
  check('无名称无链接的空任务不进配置',
    cfg.tasklist.length === 1 && cfg.tasklist[0].taskname === '剧');
  check('运行期未知字段（shareurl_ban）保留', cfg.tasklist[0].shareurl_ban === true);
  check('空值未知字段（空串/空数组）剔除',
    !('foo' in cfg.tasklist[0]) && !('bar' in cfg.tasklist[0]));
  check('false 布尔开关不写入 / 空数组 runweek 不写入',
    !('ignore_extension' in cfg.tasklist[0]) && !('runweek' in cfg.tasklist[0]));
  sb4.state.tasklist[1].ignore_extension = true;
  check('true 布尔开关写入', sb4.buildConfig().tasklist[0].ignore_extension === true);
  sb4.state.tasklist.push({ taskname: '第二部', shareurl: 'https://pan.quark.cn/s/b', savepath: '/y' });
  const single = sb4.buildConfig(2);
  check('buildConfig(onlyIndex) 只含指定任务',
    single.tasklist.length === 1 && single.tasklist[0].taskname === '第二部');

  /* 边界：超长/特殊字符任务名不致崩溃，且渲染时被转义 */
  const sb5 = loadPage();
  const longName = new Array(2000).join('长');
  sb5.state.tasklist.push({
    taskname: longName + '<img src=x onerror=alert(1)>',
    shareurl: 'https://pan.quark.cn/s/a"onmouseover="alert(1)',
    savepath: '/影视', pattern: '', replace: '',
  });
  let berr = null, bcfg = null;
  try { bcfg = sb5.buildConfig(); sb5.renderTasks(); sb5.validate(); } catch (e) { berr = e; }
  check('超长字符串/特殊字符输入不致页面逻辑崩溃', !berr, berr && berr.stack);
  const thtml = sb5.document.getElementById('tkList').innerHTML;
  check('任务卡片渲染：任务名/链接 HTML 转义（无 <img> 注入）',
    thtml.indexOf('<img') < 0 && thtml.indexOf('&lt;img') >= 0, thtml.slice(0, 200));
  check('超长任务名完整进入配置',
    bcfg.tasklist[0].taskname.length > 1900 && bcfg.tasklist[0].taskname.indexOf('<img') >= 0);
}

/* 用例 19：推送配置的用户可感知路径 —— 校验阻止/确认取消/防覆盖提醒/
 * 网络失败/成功推送（含触发重启任务）。全程 mock fetch + 弹窗应答驱动。 */
async function test19_pushToQlPaths() {
  console.log('[用例19] 推送配置：校验阻止/确认取消/防覆盖/网络失败/成功');
  /* 1) 校验失败 → 阻止推送 */
  let sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist[0].enddate = '2026/12/31';
  sb.pushToQl();
  await flush();
  check('校验失败 → 状态“配置有错误，已阻止推送”',
    sb.document.getElementById('qlStatus').textContent === '配置有错误，已阻止推送');
  check('校验失败 → 错误详情展示在帮助区',
    sb.document.getElementById('qlHelp').textContent.indexOf('结束日期') >= 0);
  /* 2) 有软提醒时用户取消 → 已取消推送 */
  sb = loadPage();
  fillCommonForm(sb);
  sb.state.cookies = [];
  sb.syncOutput();
  fillQlForm(sb);
  sb.pushToQl();
  await answerDialog(sb, false);
  check('软提醒确认框选“取消” → 状态“已取消推送”',
    sb.document.getElementById('qlStatus').textContent === '已取消推送');
  /* 3) 防覆盖提醒：本地空任务 vs 远端有货，取消后不推送 */
  sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist = [];
  sb.syncOutput();
  fillQlForm(sb);
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/scripts/detail', body: { code: 200, data: JSON.stringify({
      tasklist: [{ taskname: '远端剧', shareurl: 'https://pan.quark.cn/s/z', savepath: '/y' }],
      cookie: ['x'] }) } },
  ]));
  sb.pushToQl();
  await answerDialog(sb, true);  /* 软提醒（没有有效任务）确认继续 */
  await answerDialog(sb, false); /* 防覆盖提醒选择取消 */
  check('本地空 vs 远端有货 → 弹防覆盖提醒，取消后不推送',
    sb.document.getElementById('qlStatus').textContent === '已取消推送（防覆盖提醒）',
    sb.document.getElementById('qlStatus').textContent);
  /* 4) 网络失败 */
  sb = loadPage();
  fillCommonForm(sb);
  sb.syncOutput();
  fillQlForm(sb);
  sb.fetch = function () { return Promise.reject(new Error('网络中断')); };
  sb.pushToQl();
  await flush();
  check('网络失败 → 状态“推送失败”并给出原因',
    sb.document.getElementById('qlStatus').textContent === '推送失败'
      && sb.document.getElementById('qlHelp').textContent.indexOf('网络中断') >= 0);
  /* 5) 成功推送（远端无文件 → 新建），并按设置触发重启任务 */
  sb = loadPage();
  fillCommonForm(sb);
  sb.syncOutput();
  fillQlForm(sb, { cron: '主任务' });
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/scripts/detail', body: { code: 200, data: '' } },
    { url: '/ql/scripts/', body: { code: 200 } },
    { url: '/ql/crons?searchValue', body: { code: 200, data: [{ id: 5, name: '主任务' }] } },
    { url: '/ql/crons/run', body: { code: 200 } },
  ]));
  sb.pushToQl();
  await flush(40);
  check('成功推送 → 状态“已写入 …并已触发任务”',
    sb.document.getElementById('qlStatus').textContent === '已写入 quark-auto-save-ql/quark_config.json，并已触发任务「主任务」',
    sb.document.getElementById('qlStatus').textContent);
  check('成功推送 → 状态为成功样式',
    sb.document.getElementById('qlStatus').className.indexOf('ok') >= 0);
}

/* 用例 20：青龙连接 —— getToken/api 错误提示、测试连接三种结果、读取配置四种结果 */
async function test20_qlConnection() {
  console.log('[用例20] 青龙连接：getToken/api/testQl/pullFromQl');
  let sb = loadPage();
  fillQlForm(sb, { base: '', cid: 'a', cs: 'b' });
  let e1 = null; try { await sb.getToken(); } catch (e) { e1 = e; }
  check('未填地址 → “请先填青龙地址”', !!e1 && e1.message === '请先填青龙地址');
  fillQlForm(sb, { base: 'http://x', cid: '', cs: '' });
  let e2 = null; try { await sb.getToken(); } catch (e) { e2 = e; }
  check('未填 Client 凭据 → “请先填 Client ID 和 Client Secret”',
    !!e2 && e2.message.indexOf('Client ID') >= 0);
  fillQlForm(sb);
  sb.fetch = fetchRouter([{ url: '/ql/auth/token', body: { code: 200 } }]);
  let e3 = null; try { await sb.getToken(); } catch (e) { e3 = e; }
  check('token 缺失 → “拿不到 token，请核对…”', !!e3 && e3.message.indexOf('拿不到 token') >= 0);
  /* api() 错误归一 */
  sb.fetch = fetchRouter([{ url: '/ql/x', ok: false, status: 500, body: { message: '服务端炸了' } }]);
  let e4 = null; try { await sb.api('/x', { method: 'GET' }, ''); } catch (e) { e4 = e; }
  check('HTTP 500 → 错误含状态码与消息',
    !!e4 && e4.message === 'HTTP 500：服务端炸了' && e4.status === 500, e4 && e4.message);
  sb.fetch = fetchRouter([{ url: '/ql/x', body: { code: 400, message: '参数错误' } }]);
  let e5 = null; try { await sb.api('/x', { method: 'GET' }, 'TK'); } catch (e) { e5 = e; }
  check('返回码非 200 → 抛出后端 message', !!e5 && e5.message === '参数错误' && e5.code === 400);
  /* testQl */
  const run = function (routes) {
    sb.fetch = fetchRouter(qlRoutes(routes));
    sb.testQl();
  };
  run([{ url: '/ql/scripts/detail', body: { code: 200, data: '' } }]);
  await flush();
  check('测试连接：无配置文件 → 提示“未发现配置文件…（推送时会创建）”',
    sb.document.getElementById('qlStatus').textContent.indexOf('未发现配置文件') >= 0
      && sb.document.getElementById('qlStatus').textContent.indexOf('推送时会创建') >= 0);
  run([{ url: '/ql/scripts/detail', body: { code: 200, data: 'not json' } }]);
  await flush();
  check('测试连接：远端配置非 JSON → “连接失败”+ 具体原因',
    sb.document.getElementById('qlStatus').textContent === '连接失败'
      && sb.document.getElementById('qlHelp').textContent.indexOf('不是合法 JSON') >= 0);
  run([{ url: '/ql/scripts/detail', body: { code: 200, data: '{"cookie":[]}' } }]);
  await flush();
  check('测试连接：配置可读 → “连接正常，配置文件可读”',
    sb.document.getElementById('qlStatus').textContent === '连接正常，配置文件可读');
  sb.fetch = fetchRouter([{ url: '/ql/auth/token', body: { code: 401, message: '无效凭据' } }]);
  sb.testQl();
  await flush();
  check('测试连接：凭据无效 → “连接失败”并展示原因',
    sb.document.getElementById('qlStatus').textContent === '连接失败'
      && sb.document.getElementById('qlHelp').textContent.indexOf('无效凭据') >= 0);
  /* pullFromQl */
  const pull = function (routes) {
    sb.fetch = fetchRouter(qlRoutes(routes));
    sb.pullFromQl();
  };
  sb.state.tasklist = [];
  pull([{ url: '/ql/scripts/detail', body: { code: 200, data: '' } }]);
  await flush();
  check('读取：配置文件不存在 → 状态含“未找到配置文件”+ 引导语',
    sb.document.getElementById('qlStatus').textContent.indexOf('未找到配置文件') >= 0
      && sb.document.getElementById('qlHelp').textContent.indexOf('请确认配置目录和文件名') >= 0);
  pull([{ url: '/ql/scripts/detail', body: { code: 200, data: 'bad' } }]);
  await flush();
  check('读取：内容非 JSON → “读取失败”+ 具体原因',
    sb.document.getElementById('qlStatus').textContent === '读取失败'
      && sb.document.getElementById('qlHelp').textContent.indexOf('不是合法 JSON') >= 0);
  pull([{ url: '/ql/scripts/detail', body: { code: 200, data: '[]' } }]);
  await flush();
  check('读取：内容不是对象 → “读取失败”+ 提示非 JSON 对象',
    sb.document.getElementById('qlStatus').textContent === '读取失败'
      && sb.document.getElementById('qlHelp').textContent.indexOf('不是 JSON 对象') >= 0);
  pull([{ url: '/ql/scripts/detail', body: { code: 200, data: '{"cookie":["远端ck"],"tasklist":[]}' } }]);
  await flush();
  check('读取：合法配置 → “已读取并填入表单”且内容进表单',
    sb.document.getElementById('qlStatus').textContent === '已读取并填入表单'
      && sb.state.cookies[0] === '远端ck');
}

/* 用例 21：任务预览与运行日志的失败/边界路径（中继错误、网络异常、日志转义） */
async function test21_previewAndLogErrors() {
  console.log('[用例21] 预览/运行日志：前置校验/失败路径/日志展示');
  let sb = loadPage();
  fillCommonForm(sb);
  sb.state.tasklist[0].shareurl = '';
  sb.previewTask(0);
  await flush();
  check('预览：未填分享链接 → 弹“请先填写分享链接”', lastDialogMsg(sb) === '请先填写分享链接');
  sb.state.tasklist[0].shareurl = 'https://pan.quark.cn/s/abcd1234';
  sb.state.cookies = [];
  sb.previewTask(0);
  await flush();
  check('预览：未填 Cookie → 弹“请先填写账号 Cookie…”',
    lastDialogMsg(sb).indexOf('请先填写账号 Cookie') >= 0);
  /* 中继返回失败 */
  fillCommonForm(sb);
  sb.fetch = function () { return Promise.resolve(fakeRes({ ok: false, message: '分享链接已失效' })); };
  sb.previewTask(0);
  await flush();
  check('预览：中继报错 → 弹窗正文展示失败原因',
    sb.document.getElementById('modalBody').innerHTML.indexOf('分享链接已失效') >= 0);
  /* 网络异常 */
  sb.fetch = function () { return Promise.reject(new Error('网络超时')); };
  sb.previewTask(0);
  await flush();
  check('预览：网络异常 → 弹窗正文“预览失败：…”',
    sb.document.getElementById('modalBody').innerHTML.indexOf('预览失败：网络超时') >= 0);
  /* 运行日志 */
  sb = loadPage();
  fillQlForm(sb, { cron: '' });
  sb.showLog();
  await flush();
  check('日志：未填任务名 → 弹“请先在青龙连接区填写任务名称…”',
    lastDialogMsg(sb).indexOf('请先在青龙连接区填写任务名称') >= 0);
  fillQlForm(sb, { cron: '主任务' });
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/crons?searchValue', body: { code: 200, data: [{ id: 9, name: '主任务' }] } },
    { url: '/ql/crons/9/log', body: { code: 200, data: '日志<b>内容</b>' } },
  ]));
  sb.showLog();
  await flush();
  const logHtml = sb.document.getElementById('modalBody').innerHTML;
  check('日志：正文以 <pre> 展示且 HTML 转义',
    logHtml.indexOf('logpre') >= 0 && logHtml.indexOf('&lt;b&gt;') >= 0 && logHtml.indexOf('<b>') < 0);
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/crons?searchValue', body: { code: 200, data: [] } },
  ]));
  sb.showLog();
  await flush();
  check('日志：找不到任务 → “未找到任务「主任务」”',
    sb.document.getElementById('modalBody').innerHTML.indexOf('未找到任务「主任务」') >= 0);
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/crons?searchValue', body: { code: 200, data: [{ id: 9, name: '主任务' }] } },
    { url: '/ql/crons/9/log', body: { code: 400, message: 'OpenAPI 未实现' } },
  ]));
  sb.showLog();
  await flush();
  check('日志：接口不支持 → 提示去青龙面板查看',
    sb.document.getElementById('modalBody').innerHTML.indexOf('不支持查日志') >= 0);
}

/* 用例 22：同步脚本状态汇总 + 单任务执行前置防呆提示 */
async function test22_syncScriptsAndRunTask() {
  console.log('[用例22] 同步脚本汇总/单任务执行前置校验');
  let sb = loadPage();
  fillQlForm(sb);
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/_qlfiles', body: [{ p: 'quark_auto_save.py', sha256: 'h1', size: 10 }] },
    { url: '/ql/scripts/detail', body: { code: 200, data: '' } },
    { url: '/_qlfile', body: 'print(1)' },
    { url: '/ql/scripts/', body: { code: 200 } },
  ]));
  sb.syncScripts();
  await flush(30);
  check('同步：远端缺文件 → 状态汇总“新增 1”',
    sb.document.getElementById('qlStatus').textContent.indexOf('同步完成：新增 1，更新 0，一致 0，跳过二进制 0') >= 0,
    sb.document.getElementById('qlStatus').textContent);
  check('同步：明细列出“新增：quark_auto_save.py”',
    sb.document.getElementById('qlHelp').textContent.indexOf('新增：quark_auto_save.py') >= 0);
  /* 二进制跳过 */
  sb = loadPage();
  fillQlForm(sb);
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/_qlfiles', body: [{ p: 'data.bin', binary: true }] },
  ]));
  sb.syncScripts();
  await flush();
  check('同步：二进制文件跳过并提示手动放置',
    sb.document.getElementById('qlStatus').textContent.indexOf('跳过二进制 1') >= 0
      && sb.document.getElementById('qlHelp').textContent.indexOf('跳过（二进制，请在青龙手动放置一次）：data.bin') >= 0);
  /* 本地目录读取失败 */
  sb = loadPage();
  fillQlForm(sb);
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/_qlfiles', body: { message: '本地运行体目录不存在' } },
  ]));
  sb.syncScripts();
  await flush();
  check('同步：本地目录读不到 → “同步失败”并给原因',
    sb.document.getElementById('qlStatus').textContent === '同步失败'
      && sb.document.getElementById('qlHelp').textContent.indexOf('本地运行体目录不存在') >= 0);
  /* 单个本地文件读取失败 */
  sb = loadPage();
  fillQlForm(sb);
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/_qlfiles', body: [{ p: 'a.py', sha256: 'h', size: 5 }] },
    { url: '/ql/scripts/detail', body: { code: 200, data: '' } },
    { url: '/_qlfile', ok: false, status: 404, body: '本地文件不存在' },
  ]));
  sb.syncScripts();
  await flush();
  check('同步：单个文件读失败 → 汇总含“失败 1”且为错误样式',
    sb.document.getElementById('qlStatus').textContent.indexOf('失败 1') >= 0
      && sb.document.getElementById('qlStatus').className.indexOf('err') >= 0,
    sb.document.getElementById('qlStatus').textContent);
  check('同步：失败明细含文件名与原因',
    sb.document.getElementById('qlHelp').textContent.indexOf('失败：读取本地 a.py') >= 0);
  /* runTask 前置防呆（四连提示） */
  let s = loadPage();
  fillCommonForm(s);
  s.state.tasklist[0].shareurl = '';
  s.runTask(0);
  await flush(5);
  check('单任务执行：未填分享链接 → 弹“请先填写分享链接”',
    lastDialogMsg(s) === '请先填写分享链接');
  s = loadPage();
  fillCommonForm(s);
  fillQlForm(s, { base: '', cid: '', cs: '' });
  s.runTask(0);
  await flush(5);
  check('单任务执行：未填青龙连接 → 弹“请先填写青龙连接信息…”',
    lastDialogMsg(s) === '请先填写青龙连接信息（地址 / Client ID / Client Secret）');
  s = loadPage();
  fillCommonForm(s);
  fillQlForm(s, { cron: '' });
  s.runTask(0);
  await flush(5);
  check('单任务执行：未填主任务名 → 弹提示先填任务名称',
    lastDialogMsg(s).indexOf('请先在青龙连接区填写主任务名称') >= 0);
  s = loadPage();
  fillCommonForm(s);
  fillQlForm(s, { cron: '主任务' });
  s.state.cookies = [];
  s.runTask(0);
  await flush(5);
  check('单任务执行：无 Cookie → 弹“请先填写账号 Cookie…”',
    lastDialogMsg(s).indexOf('请先填写账号 Cookie') >= 0);
  /* 空 Cookie 行（空字符串/纯空白）不算已填写凭据，前置检查必须拦截 */
  s = loadPage();
  fillCommonForm(s);
  fillQlForm(s, { cron: '主任务' });
  s.state.cookies = [''];
  s.runTask(0);
  await flush(5);
  check('单任务执行：空字符串 Cookie 行 → 仍弹“请先填写账号 Cookie…”',
    lastDialogMsg(s).indexOf('请先填写账号 Cookie') >= 0, lastDialogMsg(s));
  s = loadPage();
  fillCommonForm(s);
  fillQlForm(s, { cron: '主任务' });
  s.state.cookies = ['', '  '];
  s.runTask(0);
  await flush(5);
  check('单任务执行：纯空白 Cookie 行 → 同样拦截',
    lastDialogMsg(s).indexOf('请先填写账号 Cookie') >= 0, lastDialogMsg(s));
  /* 反向确认：混有空行但存在有效 Cookie → 通过前置检查，进入确认弹窗 */
  s = loadPage();
  fillCommonForm(s);
  fillQlForm(s, { cron: '主任务' });
  s.state.cookies = ['', '__uid=1; __pus=a'];
  s.runTask(0);
  await flush(5);
  check('单任务执行：空行+有效 Cookie → 通过前置检查进入确认弹窗',
    lastDialogMsg(s).indexOf('以独立配置推送到青龙并立即执行') >= 0, lastDialogMsg(s));
  await answerDialog(s, false); // 取消，不进入真实网络流程
}

/* 用例 23：粘贴导入任务 —— 剪贴板直读 / 手动粘贴框 / 非法输入提示 */
async function test23_clipboardTask() {
  console.log('[用例23] 粘贴导入任务：剪贴板/手动粘贴/非法输入');
  /* 剪贴板直接命中 JSON */
  let sb = loadPage();
  sb.navigator = { clipboard: { readText: function () {
    return Promise.resolve('{"taskname":"剪贴板剧","shareurl":"https://pan.quark.cn/s/y","savepath":"/z"}');
  } } };
  sb.addTaskFromClipboard();
  await flush();
  check('剪贴板内容为合法任务 JSON → 直接导入',
    sb.state.tasklist.length === 1 && sb.state.tasklist[0].taskname === '剪贴板剧');
  check('导入成功 → 弹“已导入任务…”提示',
    lastDialogMsg(sb).indexOf('已导入任务「剪贴板剧」') >= 0, lastDialogMsg(sb));
  /* 无剪贴板权限 → 走手动粘贴框（uiPrompt），运行期字段不导入 */
  const sb2 = loadPage();
  sb2.navigator = {}; // clipboard.readText 抛错 → 走粘贴框
  sb2.addTaskFromClipboard();
  await answerDialog(sb2, true,
    '{"taskname":"手动剧","shareurl":"https://pan.quark.cn/s/m","shareurl_ban":"已失效"}');
  check('手动粘贴框导入：任务进入列表', sb2.state.tasklist.length === 1
    && sb2.state.tasklist[0].taskname === '手动剧');
  check('手动粘贴导入：运行期 shareurl_ban 不随导入',
    sb2.state.tasklist[0].shareurl_ban === undefined,
    JSON.stringify(sb2.state.tasklist[0]));
  check('手动粘贴导入 → 弹“已导入任务…”提示',
    lastDialogMsg(sb2).indexOf('已导入任务「手动剧」') >= 0, lastDialogMsg(sb2));
  /* 非法 JSON / 非对象 JSON */
  const sb3 = loadPage();
  sb3.navigator = { clipboard: { readText: function () { return Promise.resolve('垃圾'); } } };
  sb3.addTaskFromClipboard();
  await answerDialog(sb3, true, '垃圾');
  check('粘贴非法 JSON → 弹“解析失败：不是合法 JSON”',
    lastDialogMsg(sb3).indexOf('解析失败：不是合法 JSON') >= 0, lastDialogMsg(sb3));
  check('解析失败时任务未进列表', sb3.state.tasklist.length === 0);
  if (sb3.cfmResolveFn) { sb3.cfmResolve(true); await flush(5); } // 关掉上一轮未应答的提示弹窗
  sb3.navigator = { clipboard: { readText: function () { return Promise.resolve('垃圾'); } } };
  sb3.addTaskFromClipboard();
  await answerDialog(sb3, true, '[1,2]');
  check('粘贴非对象 JSON（数组）→ 提示应为 JSON 对象',
    lastDialogMsg(sb3).indexOf('应是一个 JSON 对象') >= 0, lastDialogMsg(sb3));
}

/* 用例 24：魔法正则渲染安全 —— onclick 下标传参，恶意键名不构成注入面 */
async function test24_magicRegexRenderSafety() {
  console.log('[用例24] 魔法正则渲染安全（键名不进 onclick）');
  const evil = "');alert(1);//";
  let sb = loadPage();
  sb.state.magic_regex[evil] = { pattern: 'a.mp4', replace: 'b.mp4' };
  sb.renderMagicRegex();
  const html = sb.document.getElementById('mrList').innerHTML;
  check('已添加列表：恶意键名原文不出现在渲染结果里',
    html.indexOf(evil) < 0, html.slice(0, 200));
  check('已添加列表：删除按钮按下标传参（delMagicRegex(0)）',
    html.indexOf('delMagicRegex(0)') >= 0 && html.indexOf("delMagicRegex('") < 0,
    html.slice(0, 200));
  check('已添加列表：编辑输入框按下标传参（无 updMagicRegex(\' 形式）',
    html.indexOf('updMagicRegex(0,\'pattern\'') >= 0 && html.indexOf("updMagicRegex('") < 0,
    html.slice(0, 200));
  check('已添加列表：键名正文经 esc 转义后仍可见',
    html.indexOf('&#39;);alert(1);//') >= 0, html.slice(0, 200));
  /* 预设列表：注入恶意键名到 PRESETS，渲染同样不能把键名拼进 addPreset 字符串 */
  sb.PRESETS[evil] = { pattern: 'p', replace: 'r' };
  sb.renderMagicPresets();
  const pHtml = sb.document.getElementById('mrPresets').innerHTML;
  check('预设列表：恶意键名原文不出现在渲染结果里',
    pHtml.indexOf(evil) < 0, pHtml.slice(0, 200));
  check('预设列表：预设芯片按下标传参（无 addPreset(\' 形式）',
    pHtml.indexOf("addPreset('") < 0 && /addPreset\(\d+\)/.test(pHtml),
    pHtml.slice(0, 200));
  /* 交互回归：按下标删除恶意键名 */
  const delMr = sb.delMagicRegex(0);
  await answerDialog(sb, true);
  await delMr;
  check('删除：下标 0 对应恶意键名被移除',
    !sb.state.magic_regex[evil] && Object.keys(sb.state.magic_regex).length === 0,
    JSON.stringify(Object.keys(sb.state.magic_regex)));
  /* 交互回归：addPreset 按下标回查预设键名并克隆内容 */
  sb.addPreset(0);
  const pk = Object.keys(sb.PRESETS)[0];
  check('预设添加：下标 0 回查到第一个预设键名并加入列表',
    !!sb.state.magic_regex[pk]
      && sb.state.magic_regex[pk].pattern === sb.PRESETS[pk].pattern
      && sb.state.magic_regex[pk].replace === sb.PRESETS[pk].replace,
    JSON.stringify(Object.keys(sb.state.magic_regex)));
  /* 交互回归：updMagicRegex 按下标回查键名并写入字段 */
  sb.updMagicRegex(0, 'pattern', '自定义pattern');
  check('编辑：下标 0 回查到键名并更新 pattern',
    sb.state.magic_regex[pk].pattern === '自定义pattern');
  /* 交互回归：addMagicRegex 仍按提示输入的键名添加 */
  sb.prompt = function () { return '$NEW_RULE'; };
  sb.addMagicRegex();
  check('新增：提示输入键名后仍加入 magic_regex', !!sb.state.magic_regex['$NEW_RULE']);
  /* 交互回归：addPreset 越界下标安全返回，不误加 */
  sb.addPreset(999);
  check('预设添加：越界下标安全返回（不新增）',
    !sb.state.magic_regex[evil] && Object.keys(sb.state.magic_regex).length === 2,
    JSON.stringify(Object.keys(sb.state.magic_regex)));
}

/* 用例 25：立即运行 —— 触发后自动弹出日志窗口实时显示（不再引导“上方运行日志”） */
async function test25_cronRunOnceShowsLog() {
  console.log('[用例25] 立即运行：触发后自动弹窗实时显示日志');
  let sb = loadPage();
  fillQlForm(sb, { cron: '主任务' });
  sb.cronTaskCache = [{ id: 60, name: '夸克自动追更', command: 'task quark/quark_auto_save.py', enabled: 1 }];
  /* 同一路由第一次返回旧日志（触发前留底），之后返回带“程序结束”的新日志 */
  let logCalls = 0;
  sb.fetch = fetchRouter(qlRoutes([
    {
      url: '/ql/crons/60/log',
      body: function () {
        logCalls++;
        return { code: 200, data: logCalls === 1 ? '旧一轮日志' : '## 开始执行...\n===============程序结束===============' };
      },
    },
    { url: '/ql/crons/run', body: { code: 200 } },
  ]));
  sb.cronRunOnce(0);
  await flush(50);
  check('立即运行：触发前先留底旧日志（第一次请求返回旧日志）', logCalls >= 1);
  check('立即运行：自动弹出「运行日志」弹窗',
    sb.document.getElementById('modalTitle').textContent === '运行日志');
  const body = sb.document.getElementById('modalBody').innerHTML;
  check('立即运行：弹窗实时显示日志并提示执行完成',
    body.indexOf('执行完成，日志：') >= 0 && body.indexOf('程序结束') >= 0, body.slice(0, 120));
  check('立即运行：状态栏不再引导去上方点「运行日志」',
    sb.document.getElementById('cronStatus').textContent === '任务「夸克自动追更」已触发运行',
    sb.document.getElementById('cronStatus').textContent);
}

/* 用例 26：启动自动刷新任务列表 —— 有凭据自动加载；凭据缺失/不全保持安静 */
async function test26_autoCronRefreshOnBoot() {
  console.log('[用例26] 启动自动刷新任务列表');
  const boot = { base: 'http://ql.test:5700', cid: 'cid-x', cs: 'cs-x', path: 'quark', file: 'quark_config.json', cron: '主任务' };
  const routes = qlRoutes([
    { url: '/ql/scripts/detail', body: { code: 200, data: '{"tasklist":[]}' } },
    { url: '/ql/crons', body: { code: 200, data: { total: 1, data: [
      { id: 60, name: '夸克自动追更', command: 'task quark/quark_auto_save.py', labels: ['quark'] },
    ] } } },
  ]);
  let sb = loadPage({ boot: boot, fetch: fetchRouter(routes) });
  await flush(80);
  check('有凭据启动：任务列表自动加载',
    sb.document.getElementById('cronStatus').textContent.indexOf('已加载 1') >= 0,
    sb.document.getElementById('cronStatus').textContent);
  check('有凭据启动：缓存里拿到本项目的任务',
    sb.cronTaskCache && sb.cronTaskCache.length === 1 && sb.cronTaskCache[0].id === 60,
    JSON.stringify((sb.cronTaskCache || []).length));
  /* 无凭据：不发起自动刷新，状态栏保持安静 */
  sb = loadPage({ boot: {} });
  await flush(50);
  check('无凭据启动：不自动刷新且无报错噪音',
    sb.document.getElementById('cronStatus').textContent === '',
    sb.document.getElementById('cronStatus').textContent);
  /* 凭据不全（缺 Client Secret）：同样保持安静 */
  sb = loadPage({ boot: { base: boot.base, cid: boot.cid } });
  await flush(50);
  check('凭据不全启动：不自动刷新且无报错噪音',
    sb.document.getElementById('cronStatus').textContent === '',
    sb.document.getElementById('cronStatus').textContent);
}

/* 用例 27：单任务专用任务的定时规则 —— 固定 @once（不抄主任务规则），已有旧规则会被更新清掉 */
async function test27_singleCronOnce() {
  console.log('[用例27] 单任务专用任务定时规则 @once');
  /* 公共路由：详情/建文件/启停/运行/日志；/ql/crons 按方法分流并捕获请求体 */
  function onceRoutes(existingSingle) {
    const captured = { create: null, update: null };
    let logCalls = 0;
    const routes = qlRoutes([
      { url: '/ql/scripts/detail', body: { code: 200, data: '' } },
      { url: '/ql/scripts/', body: { code: 200 } },
      { url: '/ql/crons/run', body: { code: 200 } },
      { url: '/ql/crons/disable', body: { code: 200 } },
      { url: '/ql/crons/', body: function (url) {
        logCalls++;
        return { code: 200, data: logCalls === 1 ? '' : '===============程序结束===============' };
      } },
      { url: '/ql/crons', body: function (url, opts) {
        const m = url.match(/searchValue=([^&]*)/);
        const sv = m ? decodeURIComponent(m[1]) : '';
        if (opts.method === 'GET') {
          if (sv.indexOf('单任务') >= 0) {
            return { code: 200, data: existingSingle
              ? { data: [Object.assign({ name: sv }, existingSingle)] }
              : { data: [] } };
          }
          return { code: 200, data: { data: [{ id: 60, name: sv, command: 'task quark/quark_auto_save.py', schedule: '0 */2 * * *' }] } };
        }
        if (opts.method === 'POST') { captured.create = JSON.parse(opts.body); return { code: 200, data: { id: 63 } }; }
        if (opts.method === 'PUT') { captured.update = JSON.parse(opts.body); return { code: 200 } }
        return { code: 400 };
      } },
    ]);
    return { routes: routes, captured: captured };
  }
  function bootSb(existingSingle) {
    const r = onceRoutes(existingSingle);
    const sb = loadPage({ boot: { base: 'http://ql.test:5700', cid: 'cid-x', cs: 'cs-x', path: 'quark', file: 'quark_config.json', cron: '主任务' }, fetch: fetchRouter(r.routes) });
    fillCommonForm(sb);
    return { sb: sb, captured: r.captured };
  }
  /* 场景一：专用任务不存在 → 创建，body 里 schedule 必须是 @once */
  let a = bootSb(null);
  a.sb.runTask(0);
  await answerDialog(a.sb, true);
  await flush(120);
  check('创建路径：请求体 schedule 为 @once（不抄主任务规则）',
    !!(a.captured.create && a.captured.create.schedule === '@once'),
    JSON.stringify(a.captured.create));
  check('创建路径：流程走完弹窗显示执行完成',
    a.sb.document.getElementById('modalBody').innerHTML.indexOf('执行完成') >= 0,
    a.sb.document.getElementById('modalBody').innerHTML.slice(0, 100));
  /* 场景二：专用任务已存在且带旧规则 → 触发更新，把规则改成 @once */
  let b = bootSb({ id: 61, command: 'task quark/quark_auto_save.py single_quark_config.json', schedule: '0 */2 * * *' });
  b.sb.runTask(0);
  await answerDialog(b.sb, true);
  await flush(120);
  check('更新路径：已存在的旧规则任务被更新为 @once',
    !!(b.captured.update && b.captured.update.id === 61 && b.captured.update.schedule === '@once'),
    JSON.stringify(b.captured.update));
}

/* 用例 28：页签切换与卡片折叠 —— switchTab 的 class 置换与 qas_tab 持久化、
 * 非法页签防御、toggleCard 的 collapsed 切换与 qas_collapsed 收集、
 * restoreTabs 从 localStorage 恢复页签与折叠态、不存在 id 安全返回 */
async function test29_fabPush() {
  console.log('[用例29] 悬浮推送按钮');
  var sb = loadPage();
  /* 成功路径：替换 pushToQl 为受控桩，验证弹窗反馈与按钮禁用恢复 */
  var seenDisabled = null;
  sb.pushToQl = async function () {
    seenDisabled = sb.document.getElementById('fabPush').disabled;
    sb.setStatus('qlStatus', '已推送到青龙（新建配置）', 'ok');
  };
  await sb.fabPush();
  check('成功：执行期间按钮禁用', seenDisabled === true, String(seenDisabled));
  check('成功：弹窗标题为「推送结果」',
    sb.document.getElementById('modalTitle').textContent === '推送结果');
  var okHtml = sb.document.getElementById('modalBody').innerHTML;
  check('成功：弹窗含 ✅ 与成功文案',
    okHtml.indexOf('✅') >= 0 && okHtml.indexOf('已推送到青龙') >= 0, okHtml);
  check('成功：结束后按钮解除禁用', sb.document.getElementById('fabPush').disabled === false);
  /* 失败路径：err 状态 + help 详情（含 HTML 转义校验） */
  sb.closeModal();
  sb.pushToQl = async function () {
    sb.setStatus('qlStatus', '配置有错误，已阻止推送', 'err');
    sb.document.getElementById('qlHelp').textContent = '<脚本名> 不能为空';
  };
  await sb.fabPush();
  var errHtml = sb.document.getElementById('modalBody').innerHTML;
  check('失败：弹窗含 ⚠️ 与错误文案',
    errHtml.indexOf('⚠️') >= 0 && errHtml.indexOf('已阻止推送') >= 0, errHtml);
  check('失败：help 详情进 res-detail 且已转义',
    errHtml.indexOf('res-detail') >= 0 && errHtml.indexOf('&lt;脚本名&gt;') >= 0, errHtml);
  /* 取消路径：ℹ️ 提示 */
  sb.closeModal();
  sb.pushToQl = async function () { sb.setStatus('qlStatus', '已取消推送'); };
  await sb.fabPush();
  check('取消：弹窗用 ℹ️ 而非 ⚠️',
    sb.document.getElementById('modalBody').innerHTML.indexOf('ℹ️') >= 0);
  sb.closeModal();
}

async function test28_tabSwitchAndCardCollapse() {
  console.log('[用例28] 页签切换与卡片折叠');
  /* 可读写的 localStorage 假件（vm 沙箱全局可后挂；store 由用例侧持有以便断言） */
  function attachStorage(sb, init) {
    const store = Object.assign({}, init || {});
    sb.localStorage = {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem: function (k, v) { store[k] = String(v); },
    };
    return store;
  }
  /* 让 querySelectorAll('.card') 返回注册的卡片（toggleCard 收集 collapsed 依赖它；
   * 替身元素默认没有 id 属性，这里一并补上，否则收集时 if (c.id) 会全部跳过） */
  function registerCards(sb, ids) {
    const cards = ids.map(function (id) {
      const el = sb.document.getElementById(id);
      el.id = id;
      return el;
    });
    sb.document.querySelectorAll = function (sel) { return sel === '.card' ? cards.slice() : []; };
  }

  /* --- 场景一/二：switchTab 切换、持久化与非法入参 --- */
  let sb = loadPage();
  let store = attachStorage(sb);
  sb.switchTab('adv');
  check('切到 adv：pane-adv 与 navBtnAdv 带 on',
    sb.document.getElementById('pane-adv').classList.contains('on') &&
    sb.document.getElementById('navBtnAdv').classList.contains('on'));
  check('切到 adv：其余页签与按钮的 on 全部摘除',
    !sb.document.getElementById('pane-cfg').classList.contains('on') &&
    !sb.document.getElementById('pane-ql').classList.contains('on') &&
    !sb.document.getElementById('navBtnCfg').classList.contains('on'));
  check('切到 adv：qas_tab 持久化为 adv', store.qas_tab === 'adv', String(store.qas_tab));
  sb.switchTab('cfg');
  check('切回 cfg：pane-cfg/navBtnCfg 带 on，pane-adv 摘除',
    sb.document.getElementById('pane-cfg').classList.contains('on') &&
    sb.document.getElementById('navBtnCfg').classList.contains('on') &&
    !sb.document.getElementById('pane-adv').classList.contains('on'));
  check('切回 cfg：qas_tab 更新为 cfg', store.qas_tab === 'cfg', String(store.qas_tab));
  /* 左侧导航收起/展开：class 与持久化（body 无 classList 时安全跳过） */
  sb.toggleNav();
  check('收起导航：sideNav 带 folded 且 qas_nav_folded 记为 1',
    sb.document.getElementById('sideNav').classList.contains('folded') &&
    store.qas_nav_folded === '1', JSON.stringify(store));
  sb.toggleNav();
  check('展开导航：folded 摘除且 qas_nav_folded 回写为 0',
    !sb.document.getElementById('sideNav').classList.contains('folded') &&
    store.qas_nav_folded === '0', JSON.stringify(store));
  let threw = false;
  try { sb.switchTab('bogus'); } catch (e) { threw = true; }
  check('非法页签名：不崩溃且无副作用（仍停在 cfg）',
    !threw && sb.document.getElementById('pane-cfg').classList.contains('on') &&
    !sb.document.getElementById('pane-adv').classList.contains('on') &&
    store.qas_tab === 'cfg', threw ? '抛异常' : JSON.stringify(store));

  /* --- 场景三/五：toggleCard 折叠、持久化与不存在 id --- */
  sb = loadPage();
  store = attachStorage(sb);
  registerCards(sb, ['cardMagic', 'cardTasks']);
  sb.toggleCard('cardMagic');
  check('折叠 cardMagic：元素带上 collapsed',
    sb.document.getElementById('cardMagic').classList.contains('collapsed'));
  check('折叠 cardMagic：qas_collapsed 记为 ["cardMagic"]',
    JSON.stringify(JSON.parse(store.qas_collapsed)) === JSON.stringify(['cardMagic']),
    store.qas_collapsed);
  sb.toggleCard('cardMagic');
  check('再点 cardMagic：展开且从 qas_collapsed 移除',
    !sb.document.getElementById('cardMagic').classList.contains('collapsed') &&
    JSON.parse(store.qas_collapsed).length === 0, store.qas_collapsed);
  threw = false;
  try { sb.toggleCard('no-such-card'); } catch (e) { threw = true; }
  check('折叠不存在的卡片：安全无崩溃且不污染记录',
    !threw && JSON.parse(store.qas_collapsed).length === 0 &&
    !sb.document.getElementById('cardMagic').classList.contains('collapsed'), store.qas_collapsed);

  /* --- 场景四：restoreTabs 从 localStorage 恢复 --- */
  sb = loadPage();
  store = attachStorage(sb, { qas_tab: 'ql', qas_collapsed: JSON.stringify(['cardTasks']) });
  sb.restoreTabs();
  check('恢复：pane-ql 激活、pane-cfg 熄灭',
    sb.document.getElementById('pane-ql').classList.contains('on') &&
    !sb.document.getElementById('pane-cfg').classList.contains('on'));
  check('恢复：cardTasks 带上 collapsed',
    sb.document.getElementById('cardTasks').classList.contains('collapsed'));
  check('恢复：navBtnQl 激活且 qas_tab 回写为 ql',
    sb.document.getElementById('navBtnQl').classList.contains('on') && store.qas_tab === 'ql');
}

/* 用例 30：主任务立即运行前的配置一致性提醒 —— 远端与表单不一致先确认（防忘推） */
async function test30_runOnceConfigDiff() {
  console.log('[用例30] 立即运行：远端配置与表单不一致先提醒');
  /* 纯函数 runOnceDiffMsg：与推送同口径，仅运行期字段差异不算不一致 */
  let sb = loadPage();
  const mk = function (ban) {
    const t = { taskname: '剧A', shareurl: 'https://pan.quark.cn/s/a', savepath: '/a', pattern: '' };
    if (ban) t.shareurl_ban = 'x';
    return { cookie: ['ck'], tasklist: [t] };
  };
  check('仅运行期字段（shareurl_ban）差异 → 不提醒', sb.runOnceDiffMsg(mk(false), mk(true)) === '');
  const two = mk(false);
  two.tasklist.push({ taskname: '剧B', shareurl: 'https://pan.quark.cn/s/b', savepath: '/b', pattern: '' });
  const d1 = sb.runOnceDiffMsg(mk(false), two);
  check('任务数不同 → 提醒并点名只在青龙的任务',
    d1.indexOf('任务数不同') >= 0 && d1.indexOf('「剧B」只在青龙') >= 0, d1);
  const onlyLocal = mk(false);
  onlyLocal.tasklist.push({ taskname: '剧C', shareurl: 'https://pan.quark.cn/s/c', savepath: '/c', pattern: '' });
  const d2 = sb.runOnceDiffMsg(onlyLocal, mk(false));
  check('本地多出的任务（未推送）→ 提醒「只在本地」', d2.indexOf('「剧C」只在本地') >= 0, d2);
  const ckDiff = mk(false); ckDiff.cookie = ['ck', 'ck2'];
  const d3 = sb.runOnceDiffMsg(ckDiff, mk(false));
  check('账号 Cookie 数不同 → 提醒', d3.indexOf('账号 Cookie 数不同') >= 0, d3);
  const patDiff = mk(false); patDiff.tasklist[0].pattern = 'X.mp4';
  const d4 = sb.runOnceDiffMsg(patDiff, mk(false));
  check('其他字段差异 → 兜底提醒', d4.indexOf('部分配置项与青龙不一致') >= 0, d4);

  /* 集成：主任务 + 远端不一致 → 弹确认；取消不触发运行 */
  sb = loadPage();
  fillQlForm(sb, { cron: '夸克自动追更' });
  sb.state.cookies.push('__uid=1; a');
  sb.state.tasklist.push({ taskname: '本地新剧', shareurl: 'https://pan.quark.cn/s/n', savepath: '/n', pattern: '' });
  sb.cronTaskCache = [{ id: 60, name: '夸克自动追更', command: 'task quark/quark_auto_save.py', labels: ['quark'] }];
  let runCalled = 0, logCalls = 0;
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/scripts/detail', body: { code: 200, data: JSON.stringify({ cookie: ['__uid=1; a'], tasklist: [] }) } },
    { url: '/ql/crons/60/log', body: function () { logCalls++; return { code: 200, data: logCalls === 1 ? '旧一轮日志' : '## 开始执行...\n===============程序结束===============' }; } },
    { url: '/ql/crons/run', body: function () { runCalled++; return { code: 200 }; } },
  ]));
  let p = sb.cronRunOnce(0);
  await answerDialog(sb, false);
  await p;
  const dlg = lastDialogMsg(sb);
  check('不一致 → 弹确认（含差异要点与“请先推送”引导）',
    dlg.indexOf('不一致') >= 0 && dlg.indexOf('只在本地') >= 0 && dlg.indexOf('推送') >= 0, dlg);
  check('取消 → 不触发运行接口', runCalled === 0);
  check('取消 → 状态栏提示已取消',
    sb.document.getElementById('cronStatus').textContent.indexOf('已取消') >= 0,
    sb.document.getElementById('cronStatus').textContent);

  /* 仍要运行 → 照常触发（新沙箱，避免日志轮询基线串扰） */
  sb = loadPage();
  fillQlForm(sb, { cron: '夸克自动追更' });
  sb.state.cookies.push('__uid=1; a');
  sb.state.tasklist.push({ taskname: '本地新剧', shareurl: 'https://pan.quark.cn/s/n', savepath: '/n', pattern: '' });
  sb.cronTaskCache = [{ id: 60, name: '夸克自动追更', command: 'task quark/quark_auto_save.py', labels: ['quark'] }];
  let run2 = 0, log2 = 0;
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/scripts/detail', body: { code: 200, data: JSON.stringify({ cookie: [], tasklist: [] }) } },
    { url: '/ql/crons/60/log', body: function () { log2++; return { code: 200, data: log2 === 1 ? '旧一轮日志' : '## 开始执行...\n===============程序结束===============' }; } },
    { url: '/ql/crons/run', body: function () { run2++; return { code: 200 }; } },
  ]));
  sb.cronRunOnce(0);
  await answerDialog(sb, true);
  await flush(50);
  check('仍要运行 → 照常触发运行接口', run2 === 1,
    'run2=' + run2 + ' 状态=' + sb.document.getElementById('cronStatus').textContent);

  /* 配置完全一致 → 无感直通（不弹窗直接运行） */
  sb = loadPage();
  fillQlForm(sb, { cron: '夸克自动追更' });
  fillCommonForm(sb);
  sb.cronTaskCache = [{ id: 60, name: '夸克自动追更', command: 'task quark/quark_auto_save.py', labels: ['quark'] }];
  const same = sb.buildConfig();
  let run3 = 0, log3 = 0;
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/scripts/detail', body: { code: 200, data: JSON.stringify(same) } },
    { url: '/ql/crons/60/log', body: function () { log3++; return { code: 200, data: log3 === 1 ? '旧一轮日志' : '## 开始执行...\n===============程序结束===============' }; } },
    { url: '/ql/crons/run', body: function () { run3++; return { code: 200 }; } },
  ]));
  sb.cronRunOnce(0);
  await flush(50);
  check('配置一致 → 不弹确认直接运行', run3 === 1 && !sb.cfmResolveFn,
    'run3=' + run3 + ' 状态=' + sb.document.getElementById('cronStatus').textContent + ' dlg=' + lastDialogMsg(sb));

  /* 单任务专用任务（主任务名 + -单任务）→ 不比对主配置 */
  sb = loadPage();
  fillQlForm(sb, { cron: '主任务' });
  sb.cronTaskCache = [{ id: 61, name: '主任务-单任务', command: 'task x.py single.json', labels: ['quark'] }];
  let run4 = 0, detail4 = 0, log4 = 0;
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/scripts/detail', body: function () { detail4++; return { code: 200, data: '{}' }; } },
    { url: '/ql/crons/61/log', body: function () { log4++; return { code: 200, data: log4 === 1 ? '旧一轮日志' : '## 开始执行...\n===============程序结束===============' }; } },
    { url: '/ql/crons/run', body: function () { run4++; return { code: 200 }; } },
  ]));
  sb.cronRunOnce(0);
  await flush(50);
  check('单任务专用任务 → 不拉主配置比对（detail 零调用）', detail4 === 0);
  check('单任务专用任务 → 直接触发运行', run4 === 1);

  /* 远端拉取失败 → 不阻塞，照常运行 */
  sb = loadPage();
  fillQlForm(sb, { cron: '夸克自动追更' });
  fillCommonForm(sb);
  sb.cronTaskCache = [{ id: 60, name: '夸克自动追更', command: 'task quark/quark_auto_save.py', labels: ['quark'] }];
  let run5 = 0, log5 = 0;
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/scripts/detail', reject: '网络异常' },
    { url: '/ql/crons/60/log', body: function () { log5++; return { code: 200, data: log5 === 1 ? '旧一轮日志' : '## 开始执行...\n===============程序结束===============' }; } },
    { url: '/ql/crons/run', body: function () { run5++; return { code: 200 }; } },
  ]));
  sb.cronRunOnce(0);
  await flush(50);
  check('比对拉取失败 → 不弹窗不阻塞，照常运行', run5 === 1 && !sb.cfmResolveFn,
    'run5=' + run5 + ' 状态=' + sb.document.getElementById('cronStatus').textContent);

  /* 远端没有配置文件 → 提醒先推送 */
  sb = loadPage();
  fillQlForm(sb, { cron: '夸克自动追更' });
  fillCommonForm(sb);
  sb.cronTaskCache = [{ id: 60, name: '夸克自动追更', command: 'task quark/quark_auto_save.py', labels: ['quark'] }];
  let run6 = 0;
  sb.fetch = fetchRouter(qlRoutes([
    { url: '/ql/scripts/detail', body: { code: 200, data: '' } },
    { url: '/ql/crons/60/log', body: { code: 200, data: '旧一轮日志' } },
    { url: '/ql/crons/run', body: function () { run6++; return { code: 200 }; } },
  ]));
  p = sb.cronRunOnce(0);
  await answerDialog(sb, false);
  await p;
  check('远端无配置文件 → 弹“未找到配置文件”提醒',
    lastDialogMsg(sb).indexOf('未找到配置文件') >= 0, lastDialogMsg(sb));
  check('远端无配置文件取消 → 不触发运行', run6 === 0);
}

/* 用例 31：悬浮按钮组 —— fabTest/fabPull 把 qlStatus 结果汇总成弹窗（含
 * 失败路径转义）、fabRun 无任务名提示不触网、缓存命中传正确下标、缓存为空
 * 先刷新再运行、执行期间按钮禁用与恢复 */
async function test31_fabGroup() {
  console.log('[用例31] 悬浮按钮组');
  var sb = loadPage();
  /* fabTest：成功路径 */
  sb.testQl = async function () { sb.setStatus('qlStatus', '连接正常，配置文件可读', 'ok'); };
  await sb.fabTest();
  check('fabTest：弹窗标题为「连接测试」',
    sb.document.getElementById('modalTitle').textContent === '连接测试');
  var html = sb.document.getElementById('modalBody').innerHTML;
  check('fabTest：弹窗含 ✅ 与连接成功文案',
    html.indexOf('✅') >= 0 && html.indexOf('连接正常') >= 0, html);
  check('fabTest：结束后按钮恢复可用', sb.document.getElementById('fabTest').disabled === false);
  sb.closeModal();
  /* fabPull：失败路径，help 详情进弹窗 */
  sb.pullFromQl = async function () {
    sb.setStatus('qlStatus', '读取失败', 'err');
    sb.document.getElementById('qlHelp').textContent = '<网络> 不可达';
  };
  await sb.fabPull();
  html = sb.document.getElementById('modalBody').innerHTML;
  check('fabPull：弹窗标题「读取结果」，含 ⚠️ 与转义后详情',
    sb.document.getElementById('modalTitle').textContent === '读取结果'
      && html.indexOf('⚠️') >= 0 && html.indexOf('res-detail') >= 0
      && html.indexOf('&lt;网络&gt;') >= 0, html);
  sb.closeModal();
  /* fabRun：未填任务名称 → 提示且不刷新不运行 */
  sb = loadPage();
  var hit = 0;
  sb.cronRefresh = async function () { hit++; };
  sb.cronRunOnce = async function () { hit++; };
  var p = sb.fabRun();
  await answerDialog(sb, false);
  await p;
  check('fabRun：未填任务名称 → 弹提示且不刷新不运行',
    lastDialogMsg(sb).indexOf('任务名称') >= 0 && hit === 0, lastDialogMsg(sb));
  /* fabRun：缓存命中（主任务不在首项）→ 传正确下标 */
  sb = loadPage();
  fillQlForm(sb, { cron: '夸克自动追更' });
  sb.cronTaskCache = [
    { id: 61, name: '主任务-单任务', labels: ['quark'] },
    { id: 60, name: '夸克自动追更', labels: ['quark'] },
  ];
  var seenIdx = null, seenDisabled = null;
  sb.cronRunOnce = async function (i) {
    seenIdx = i;
    seenDisabled = sb.document.getElementById('fabRun').disabled;
  };
  await sb.fabRun();
  check('fabRun：缓存命中 → 运行下标 1（第 2 项）', seenIdx === 1, String(seenIdx));
  check('fabRun：执行期间按钮禁用、结束后恢复',
    seenDisabled === true && sb.document.getElementById('fabRun').disabled === false);
  /* fabRun：缓存为空 → 先刷新再运行。必须重新 loadPage：上一个 sb 的表单
     已被页面 init 的 /_cfg 异步链 loadQlCfg({}) 清空（沙箱 fetch 返回 {}），
     复用会让 qlCfg() 拿到空任务名走进「未填任务名称」提示 */
  sb = loadPage();
  fillQlForm(sb, { cron: '夸克自动追更' });
  sb.cronTaskCache = [];
  var refreshed = 0, runIdx = null;
  sb.cronRefresh = async function () {
    refreshed++;
    sb.cronTaskCache = [{ id: 60, name: '夸克自动追更', labels: ['quark'] }];
  };
  sb.cronRunOnce = async function (i) { runIdx = i; };
  await sb.fabRun();
  check('fabRun：缓存为空 → 先刷新一次再运行', refreshed === 1 && runIdx === 0,
    'refreshed=' + refreshed + ' runIdx=' + runIdx);
}

/* 用例 32：任务搜索与分组 —— 过滤保留原始下标、分组名可搜、分组结构与顺序、
 * 平铺搜索渲染与匹配计数、分组视图渲染与折叠交互、视图偏好持久化、
 * group 字段 buildConfig 下发 / updGroup 设删 / applyConfigToForm 读取回环 */
async function test32_taskSearchAndGroup() {
  console.log('[用例32] 任务搜索与分组');
  var sb = loadPage();
  sb.state.tasklist = [
    { taskname: '剧集A', shareurl: 'https://pan.quark.cn/s/aaaa', savepath: '/影视/剧集A', group: '剧集' },
    { taskname: '电影B', shareurl: 'https://pan.quark.cn/s/bbbb', savepath: '/影视/电影B', group: '蓝光' },
    { taskname: '散装C', shareurl: 'https://pan.quark.cn/s/cccc', savepath: '/临时' },
  ];
  /* 过滤：大小写不敏感 + 命中原始下标 */
  var vis = sb.taskFiltered(sb.state.tasklist, '影');
  check('搜索“影”：命中 2 项且保留原始下标 [0,1]',
    vis.length === 2 && vis[0].i === 0 && vis[1].i === 1,
    JSON.stringify(vis.map(function (v) { return v.i; })));
  check('搜索大小写不敏感（URL 大写命中全部）',
    sb.taskFiltered(sb.state.tasklist, 'PAN.QUARK').length === 3);
  check('分组名可搜（“蓝光”仅经 group 命中电影B）',
    (function () { var v = sb.taskFiltered(sb.state.tasklist, '蓝光');
      return v.length === 1 && v[0].i === 1 && v[0].t.taskname === '电影B'; })());
  /* 分组结构：出现顺序 + 未分组兜底 + 过滤联动 */
  var gs = sb.taskGroupsOf(sb.state.tasklist, '');
  check('分组：剧集/蓝光/未分组 按出现顺序排列',
    gs.length === 3 && gs[0].name === '剧集' && gs[1].name === '蓝光' && gs[2].name === '未分组',
    JSON.stringify(gs.map(function (g) { return g.name; })));
  check('分组随搜索过滤（“电影B”只留蓝光组 1 项）',
    (function () { var g2 = sb.taskGroupsOf(sb.state.tasklist, '电影B');
      return g2.length === 1 && g2[0].name === '蓝光' && g2[0].items.length === 1; })());
  /* 平铺搜索渲染 + 匹配计数 */
  sb.taskSearchInput('散装');
  var html = sb.document.getElementById('tkList').innerHTML;
  check('平铺搜索渲染：只显示命中行（散装C 在，电影B 不在）',
    html.indexOf('散装C') >= 0 && html.indexOf('电影B') < 0, html.slice(0, 120));
  check('过滤计数显示「匹配 1/3」',
    sb.document.getElementById('tkFilterCount').textContent === '匹配 1/3',
    sb.document.getElementById('tkFilterCount').textContent);
  check('总数徽章仍为全部任务数 3',
    String(sb.document.getElementById('tkCount').textContent) === '3');
  /* 分组视图：渲染 + 偏好持久化 + 折叠交互 */
  sb.taskSearchInput('');
  var store = {};
  sb.localStorage = {
    getItem: function (k) { return store[k] !== undefined ? store[k] : null; },
    setItem: function (k, v) { store[k] = String(v); },
  };
  sb.setTaskView('group');
  html = sb.document.getElementById('tkList').innerHTML;
  check('分组视图：表头含分组名/未分组/计数徽章',
    html.indexOf('grp-head') >= 0 && html.indexOf('未分组') >= 0 && html.indexOf('>1</span>') >= 0,
    html.slice(0, 160));
  check('分组视图：偏好持久化为 group', store.qas_task_view === 'group', JSON.stringify(store));
  sb.toggleTaskGroup(1);
  html = sb.document.getElementById('tkList').innerHTML;
  check('收起「蓝光」组：电影B 隐藏且箭头朝右',
    html.indexOf('电影B') < 0 && html.indexOf('▸') >= 0, html.slice(0, 160));
  sb.toggleTaskGroup(1);
  check('再点展开：电影B 回到列表',
    sb.document.getElementById('tkList').innerHTML.indexOf('电影B') >= 0);
  /* group 字段回环：updGroup 设/删 → buildConfig 下发；applyConfigToForm 带回 */
  sb.setTaskView('flat');
  sb.updGroup(2, '临时任务');
  check('updGroup 设值 → buildConfig 携带 group',
    sb.buildConfig().tasklist[2].group === '临时任务', JSON.stringify(sb.buildConfig().tasklist[2]));
  sb.updGroup(2, '');
  check('updGroup 清空 → group 不进配置',
    sb.buildConfig().tasklist[2].group === undefined, JSON.stringify(sb.buildConfig().tasklist[2]));
  sb.applyConfigToForm({ tasklist: [{ taskname: '回环', shareurl: 'https://pan.quark.cn/s/dddd', savepath: '/x', group: '剧集' }] });
  check('从配置读取：group 带回表单任务',
    sb.state.tasklist[0].group === '剧集', JSON.stringify(sb.state.tasklist[0]));
  /* 分组选择菜单：免手输点选、清除、开关交互 */
  sb.state.tasklist = [
    { taskname: '剧集A', shareurl: 'https://pan.quark.cn/s/a1', savepath: '/a', group: '剧集' },
    { taskname: '电影B', shareurl: 'https://pan.quark.cn/s/b1', savepath: '/b', group: '蓝光' },
    { taskname: '散C', shareurl: 'https://pan.quark.cn/s/c1', savepath: '/c' },
  ];
  sb.toggleGroupMenu(2);
  html = sb.document.getElementById('tkList').innerHTML;
  check('点「选择」：菜单列出已有分组（剧集/蓝光）',
    html.indexOf('grp-menu') >= 0 && html.indexOf('>剧集</button>') >= 0
      && html.indexOf('>蓝光</button>') >= 0, html.slice(0, 200));
  check('无分组任务的菜单不含「清除分组」', html.indexOf('清除分组') < 0);
  sb.pickGroup(2, 0);
  check('点选填值：任务3 分组变为「剧集」且菜单关闭',
    sb.state.tasklist[2].group === '剧集'
      && sb.document.getElementById('tkList').innerHTML.indexOf('grp-menu') < 0);
  check('点选后配置同步携带 group',
    sb.buildConfig().tasklist[2].group === '剧集');
  sb.toggleGroupMenu(2);
  check('有分组任务的菜单含「清除分组」',
    sb.document.getElementById('tkList').innerHTML.indexOf('清除分组') >= 0);
  sb.pickGroup(2, -1);
  check('清除分组：group 从任务上删除',
    sb.state.tasklist[2].group === undefined
      && sb.buildConfig().tasklist[2].group === undefined);
  sb.toggleGroupMenu(2);
  sb.toggleGroupMenu(2);
  check('再次点「选择」：菜单关闭',
    sb.document.getElementById('tkList').innerHTML.indexOf('grp-menu') < 0);
}

/* 用例 33：任务插件结构化编辑 —— 按值类型出控件（布尔/文本/密码/JSON 兜底）、
 * 下标寻址回写与越界安全、模板添加与重复添加、移除、原始 JSON 模式切换、
 * 非对象结构强制原始模式 */
async function test33_additionEditor() {
  console.log('[用例33] 任务插件结构化编辑');
  var sb = loadPage();
  sb.state.tasklist = [{
    taskname: 'T1', shareurl: 'https://pan.quark.cn/s/zz', savepath: '/t1',
    addition: {
      emby: { try_match: true, media_id: '123' },
      myplug: { secret_token: 'abc', limit: 5 },
      alist_sync: { enable: false, save_path: '', verify_path: '', full_path_mode: false }
    }
  }];
  sb.renderTasks();
  var html = sb.document.getElementById('tkList').innerHTML;
  check('结构化渲染：三个插件段头齐全',
    html.indexOf('>emby<') >= 0 && html.indexOf('>myplug<') >= 0 && html.indexOf('>alist_sync<') >= 0,
    html.slice(0, 200));
  check('布尔键 → 勾选框（try_match 默认勾上）',
    html.indexOf('type="checkbox" checked') >= 0, html.slice(0, 200));
  check('token/password/secret 键 → 密码框且值渲染',
    html.indexOf('type="password" value="abc"') >= 0, html.slice(0, 200));
  check('数字键 → JSON 兜底输入域',
    html.indexOf('>5</textarea>') >= 0, html.slice(0, 200));
  /* 状态摘要按插件查表：无任务开关的插件不显示状态字 */
  check('摘要查表：emby（try_match 是行为参数）不显示状态字',
    html.indexOf('已启用') < 0 && html.indexOf('未启用') >= 0, html.slice(0, 300));
  check('aplSummary 查表：emby 返回 null',
    sb.aplSummary('emby', { try_match: true }) === null);
  check('aplSummary 查表：aria2 按 auto_download 判定',
    sb.aplSummary('aria2', { auto_download: true }).on === true);
  /* 下标寻址回写 */
  sb.updAdditionKey(0, 0, 1, '456');
  check('文本回写：emby.media_id=456',
    sb.state.tasklist[0].addition.emby.media_id === '456');
  sb.updAdditionKey(0, 2, 0, true);
  check('勾选回写：alist_sync.enable=true 且同步进输出配置',
    sb.state.tasklist[0].addition.alist_sync.enable === true
      && sb.buildConfig().tasklist[0].addition.alist_sync.enable === true);
  sb.updAdditionKeyJson(0, 1, 1, '6');
  check('JSON 兜底回写：myplug.limit=6（保持数字类型）',
    sb.state.tasklist[0].addition.myplug.limit === 6);
  sb.updAdditionKeyJson(0, 1, 1, '{bad');
  check('JSON 兜底非法输入不保存',
    sb.state.tasklist[0].addition.myplug.limit === 6);
  sb.updAdditionKey(0, 9, 9, 'x');
  check('越界下标安全忽略（media_id 不受影响）',
    sb.state.tasklist[0].addition.emby.media_id === '456');
  /* 模板添加 */
  sb.addAdditionPlugin(0, 'aria2');
  check('添加插件：aria2 默认模板写入',
    JSON.stringify(sb.state.tasklist[0].addition.aria2)
      === JSON.stringify(sb.TASK_PLUGIN_CATALOG.aria2));
  check('添加插件同步进输出配置',
    sb.buildConfig().tasklist[0].addition.aria2.auto_download === false);
  var before = JSON.stringify(sb.state.tasklist[0].addition.emby);
  sb.addAdditionPlugin(0, 'emby');
  check('重复添加是空操作',
    JSON.stringify(sb.state.tasklist[0].addition.emby) === before);
  /* 移除（添加后重渲染过，段下标：emby=0） */
  sb.renderTasks();
  sb.removeAdditionPlugin(0, 0);
  check('移除插件：emby 从 addition 消失',
    sb.state.tasklist[0].addition.emby === undefined
      && sb.buildConfig().tasklist[0].addition.emby === undefined);
  /* 原始 JSON 模式切换 */
  sb.renderTasks();
  sb.toggleAdditionRaw(0);
  html = sb.document.getElementById('tkList').innerHTML;
  check('原始模式：textarea 出现且携带序列化 addition',
    /updAddition\(0,this\.value\)/.test(html) && html.indexOf('alist_sync') >= 0,
    html.slice(0, 200));
  sb.updAddition(0, '{"emby":{"media_id":9}}');
  check('原始模式文本编辑生效（整体覆盖结构化状态）',
    sb.state.tasklist[0].addition.emby.media_id === 9);
  sb.toggleAdditionRaw(0);
  check('切回结构化：新 addition 渲染为段组',
    sb.document.getElementById('tkList').innerHTML.indexOf('>emby<') >= 0);
  /* 折叠头交互：点标题展开，点行内按钮不触发 */
  var headEv = { target: { closest: function () { return null; } } };
  sb.toggleAplSection(headEv, 0, 0);
  check('点插件标题：该插件段展开',
    sb.document.getElementById('aplSec0_0').classList.contains('open'));
  var btnEv = { target: { closest: function (s) { return s === 'button' ? {} : null; } } };
  sb.toggleAplSection(btnEv, 0, 0);
  check('点删除按钮：不触发折叠切换（仍展开）',
    sb.document.getElementById('aplSec0_0').classList.contains('open'));
  /* 整卡折叠：任务插件区块默认收起，点卡片头展开/收起，点行内控件不触发
     （此刻 addition 已被改写为仅 emby 一个插件，摘要按插件名显示） */
  var cardHtml = sb.document.getElementById('tkList').innerHTML;
  check('插件卡片默认收起且头部留摘要',
    !sb.document.getElementById('aplCard0').classList.contains('open')
      && cardHtml.indexOf('>任务插件<') >= 0 && cardHtml.indexOf('>emby<') >= 0,
    cardHtml.slice(0, 300));
  sb.toggleAdditionCard(headEv, 0);
  check('点卡片头：整卡展开',
    sb.document.getElementById('aplCard0').classList.contains('open'));
  var ctlEv = { target: { closest: function (s) { return /button/.test(s) ? {} : null; } } };
  sb.toggleAdditionCard(ctlEv, 0);
  check('点行内控件：不触发整卡收起（仍展开）',
    sb.document.getElementById('aplCard0').classList.contains('open'));
  sb.toggleAdditionCard(headEv, 0);
  check('再点卡片头：整卡收起',
    !sb.document.getElementById('aplCard0').classList.contains('open'));
  /* 非对象结构 → 强制原始模式 */
  sb.state.tasklist[0].addition = 'oops';
  sb.renderTasks();
  html = sb.document.getElementById('tkList').innerHTML;
  check('非对象 addition → 强制原始模式并提示',
    html.indexOf('已自动切换原始 JSON') >= 0 && /updAddition\(0,this\.value\)/.test(html),
    html.slice(0, 200));
}

/* 用例 34：AI 正则助手 —— 读取分享文件名（pattern/replace 置空，旧正则坏了
 * 也能拿文件名）、意图为空先提示且不发请求、请求体带 trim 后意图/任务名/
 * 文件名、结果渲染（应用并预览按钮、表达式转义）、应用后回写任务并自动
 * 预览（弹窗切回「任务预览」）、错误路径（AI ok:false 可读提示 / 分享失效 /
 * 无 Cookie 前置提醒） */
async function test34_aiRegexAssistant() {
  console.log('[用例34] AI 正则助手：读取文件名 → 意图 → 生成 → 应用');
  var previewBodies = [];
  var aiBodies = [];
  var routes = [
    { url: '/quark/preview', body: function (url, opts) {
        previewBodies.push(JSON.parse((opts && opts.body) || '{}'));
        return { ok: true, list: [
          { name: 'EP01.mp4', dir: false, match: true },
          { name: '海报.jpg', dir: false, match: false },
          { name: '第四季', dir: true, match: false }
        ], paths: [], total: 3 };
      } },
    { url: '/ai/regex', body: function (url, opts) {
        aiBodies.push(JSON.parse((opts && opts.body) || '{}'));
        return { ok: true, pattern: '\\.mp4$', replace: '{E}.{EXT}' };
      } },
  ];
  var sb = loadPage({ fetch: fetchRouter(routes) });
  fillCommonForm(sb);
  var err = null;
  try { await sb.aiRegexTask(0); } catch (e) { err = e; }
  await flush();
  check('aiRegexTask 正常完成（不抛异常）', !err, err && err.stack);
  check('读取文件名走 /quark/preview 且 pattern/replace 置空',
    previewBodies.length === 1 && previewBodies[0].task.pattern === ''
      && previewBodies[0].task.replace === '',
    JSON.stringify(previewBodies[0] && previewBodies[0].task));
  check('弹窗标题与意图表单渲染（3 个文件名）',
    sb.document.getElementById('modalTitle').textContent === 'AI 助手'
      && sb.document.getElementById('modalBody').innerHTML.indexOf('id="aiIntent"') >= 0
      && sb.document.getElementById('modalBody').innerHTML.indexOf('aiGenerate()') >= 0
      && sb.document.getElementById('modalBody').innerHTML.indexOf('已读取 <b>3</b> 个') >= 0);

  /* 空意图：提示且不发 /ai/regex 请求 */
  sb.document.getElementById('aiIntent').value = '   ';
  await sb.aiGenerate();
  await flush();
  check('空意图：提示先描述规则且未发 AI 请求',
    aiBodies.length === 0
      && sb.document.getElementById('aiResult').innerHTML.indexOf('请先用一句话描述') >= 0);

  /* 正常生成：请求体 + 结果渲染 */
  sb.document.getElementById('aiIntent').value = '  只要 mp4 视频  ';
  await sb.aiGenerate();
  await flush();
  check('生成请求体：意图 trim、任务名、文件名（含目录名）',
    aiBodies.length === 1 && aiBodies[0].intent === '只要 mp4 视频'
      && aiBodies[0].taskname === '测试剧'
      && aiBodies[0].names.length === 3 && aiBodies[0].names[0] === 'EP01.mp4'
      && aiBodies[0].names[2] === '第四季',
    JSON.stringify(aiBodies[0] || {}));
  var rhtml = sb.document.getElementById('aiResult').innerHTML;
  check('结果渲染：应用按钮 + 匹配/替换表达式',
    rhtml.indexOf('aiApply(0)') >= 0 && rhtml.indexOf('\\.mp4$') >= 0
      && rhtml.indexOf('{E}.{EXT}') >= 0, rhtml);

  /* 应用并预览：回写任务 + 弹窗切回预览 */
  try { await sb.aiApply(0); } catch (e) { err = e; }
  await flush();
  check('aiApply 正常完成（不抛异常）', !err, err && err.stack);
  check('应用后任务 pattern/replace 已回写',
    sb.state.tasklist[0].pattern === '\\.mp4$'
      && sb.state.tasklist[0].replace === '{E}.{EXT}',
    JSON.stringify(sb.state.tasklist[0]));
  check('应用后自动预览：第二个 preview 请求带新正则',
    previewBodies.length === 2 && previewBodies[1].task.pattern === '\\.mp4$',
    JSON.stringify(previewBodies[1] && previewBodies[1].task));
  check('弹窗切回任务预览（意图表单已不在）',
    sb.document.getElementById('modalTitle').textContent === '任务预览'
      && sb.document.getElementById('modalBody').innerHTML.indexOf('aiIntent') < 0);

  /* 错误路径 1：AI 返回 ok:false → 结果区显示可读提示 */
  var sb2 = loadPage({ fetch: fetchRouter([
    { url: '/quark/preview', body: { ok: true, list: [{ name: 'EP01.mp4' }], paths: [] } },
    { url: '/ai/regex', body: { ok: false, message: 'AI API Key 尚未配置：请到「AI 助手」卡片填写' } },
  ]) });
  fillCommonForm(sb2);
  await sb2.aiRegexTask(0);
  await flush();
  sb2.document.getElementById('aiIntent').value = '只要 mp4';
  await sb2.aiGenerate();
  await flush();
  check('AI ok:false：结果区显示可读提示（含卡片指引）',
    sb2.document.getElementById('aiResult').innerHTML.indexOf('尚未配置') >= 0
      && sb2.document.getElementById('aiResult').innerHTML.indexOf('pv-warn') >= 0);

  /* 错误路径 2：读取分享失败 → 弹窗内显示上游 message */
  var sb3 = loadPage({ fetch: fetchRouter([
    { url: '/quark/preview', body: { ok: false, message: '分享已失效，去分享主页看看' } },
  ]) });
  fillCommonForm(sb3);
  await sb3.aiRegexTask(0);
  await flush();
  check('读取分享失败：弹窗显示上游 message',
    sb3.document.getElementById('modalBody').innerHTML.indexOf('分享已失效') >= 0
      && sb3.document.getElementById('modalBody').innerHTML.indexOf('res-hero err') >= 0);

  /* 错误路径 3：无 Cookie → 前置提醒，不发请求 */
  var sb4 = loadPage();
  sb4.state.tasklist.push({
    taskname: 'T4', shareurl: 'https://pan.quark.cn/s/zz', savepath: '/t4',
    pattern: '', replace: ''
  });
  var p4 = sb4.aiRegexTask(0);
  await answerDialog(sb4, true);
  await p4;
  check('无 Cookie：前置提醒（不发请求）',
    lastDialogMsg(sb4).indexOf('Cookie') >= 0);
}

/* 用例 35：AI 常用意图预设（方案 C）—— loadQlCfg 回填/过滤、卡片渲染转义、
   弹窗快捷填入与预填上次意图、生成时持久化 ai_last_intent、存为常用/增删改 */
async function test35_aiIntentPresets() {
  console.log('[用例35] 常用意图预设：回填过滤 / 渲染转义 / 快捷填入 / 预填 / 持久化');
  var cfgBodies = [];
  var routes = [
    { url: '/quark/preview', body: { ok: true, list: [{ name: 'EP01.mp4' }], paths: [] } },
    { url: '/ai/regex', body: { ok: true, pattern: '\\.mp4$', replace: '' } },
    { url: '/ai/prompt', body: { prompt: '内置默认提示词XYZ' } },
    { url: '/_cfg', body: function (url, opts) {
        if (opts && opts.method === 'POST') {
          cfgBodies.push(JSON.parse(opts.body || '{}'));
          return { ok: true };
        }
        // 页面启动会自动 GET /_cfg 回填：返回与手动 loadQlCfg 相同的值，
        // 否则这条异步回填链会在首次 await 时解析，把测试刚设置的意图状态清空
        return { ai_intents: ['只要 mp4 视频', '<img src=x onerror=alert(1)>'], ai_last_intent: '上次意图A', ai_prompt: '自定义系统提示词' };
      } },
  ];
  var sb = loadPage({ fetch: fetchRouter(routes) });
  fillCommonForm(sb);

  /* 空列表：卡片占位提示 */
  sb.renderAiIntents();
  check('空常用意图：卡片显示占位提示',
    sb.document.getElementById('aiIntentList').innerHTML.indexOf('还没有常用意图') >= 0);

  /* loadQlCfg：非法项过滤 + 上次意图回填 + 卡片渲染 */
  sb.loadQlCfg({ ai_intents: ['只要 mp4 视频', '', 42, '<img src=x onerror=alert(1)>'],
                 ai_last_intent: '上次意图A', ai_prompt: '自定义系统提示词',
                 tmdb_group_rule: '日漫/日剧/电影', tmdb_proxy: 'http://127.0.0.1:7890' });
  check('loadQlCfg：过滤空串/非字符串，保留合法意图',
    sb.AI_INTENTS.length === 2 && sb.AI_INTENTS[0] === '只要 mp4 视频',
    JSON.stringify(sb.AI_INTENTS));
  check('loadQlCfg：上次意图回填 AI_LAST_INTENT', sb.AI_LAST_INTENT === '上次意图A');
  check('loadQlCfg：系统提示词回填输入框',
    sb.document.getElementById('aiPrompt').value === '自定义系统提示词');
  check('aiCfg：系统提示词随 AI 卡片一并保存',
    sb.aiCfg().ai_prompt === '自定义系统提示词');
  check('loadQlCfg：分组生成规则回填输入框',
    sb.document.getElementById('tmdbGroupRule').value === '日漫/日剧/电影');
  check('aiCfg：分组生成规则随 AI 卡片一并保存',
    sb.aiCfg().tmdb_group_rule === '日漫/日剧/电影');
  check('loadQlCfg：TMDB 代理回填输入框',
    sb.document.getElementById('tmdbProxy').value === 'http://127.0.0.1:7890');
  check('aiCfg：TMDB 代理随 AI 卡片一并保存',
    sb.aiCfg().tmdb_proxy === 'http://127.0.0.1:7890');

  /* 填入默认按钮：拉取 /ai/prompt 填入输入框 + 触发防抖保存 */
  sb.aiPromptFillDefault();
  await flush(450);
  check('填入默认按钮：/ai/prompt 内容填入输入框',
    sb.document.getElementById('aiPrompt').value === '内置默认提示词XYZ');
  check('填入后触发防抖保存（ai_prompt 随卡片提交 /_cfg）',
    cfgBodies.some(function (b) { return b.ai_prompt === '内置默认提示词XYZ'; }),
    JSON.stringify(cfgBodies));
  /* 影视识别提示词的填入默认按钮：拉取 /ai/prompt?type=tmdb 填入识别提示词输入框 */
  sb.tmdbPromptFillDefault();
  await flush(450);
  check('填入默认按钮（影视识别）：默认提示词填入识别提示词输入框',
    sb.document.getElementById('tmdbPrompt').value === '内置默认提示词XYZ');
  check('填入后触发防抖保存（tmdb_prompt 随卡片提交 /_cfg）',
    cfgBodies.some(function (b) { return b.tmdb_prompt === '内置默认提示词XYZ'; }),
    JSON.stringify(cfgBodies));
  var listHtml = sb.document.getElementById('aiIntentList').innerHTML;
  check('卡片渲染：恶意意图转义、onclick 只传下标（防注入）',
    listHtml.indexOf('<img') < 0 && listHtml.indexOf('&lt;img') >= 0
      && listHtml.indexOf('aiIntentEdit(1)') >= 0 && listHtml.indexOf('aiIntentDel(1)') >= 0,
    listHtml);

  /* AI 弹窗：快捷按钮 + 输入框内联预填上次意图 */
  await sb.aiRegexTask(0);
  await flush();
  var bodyHtml = sb.document.getElementById('modalBody').innerHTML;
  check('AI 弹窗：常用意图快捷按钮（点选填入）',
    bodyHtml.indexOf('aiIntentPick(0)') >= 0 && bodyHtml.indexOf('只要 mp4 视频') >= 0);
  check('AI 弹窗：输入框预填上次意图 + 存为常用按钮',
    bodyHtml.indexOf('上次意图A') >= 0 && bodyHtml.indexOf('aiIntentSaveCur()') >= 0);

  /* 点选预设填入输入框 */
  sb.aiIntentPick(1);
  check('aiIntentPick：点选填入输入框',
    sb.document.getElementById('aiIntent').value === '<img src=x onerror=alert(1)>');

  /* 生成：ai_last_intent trim 后写入 /_cfg，内存同步更新 */
  sb.document.getElementById('aiIntent').value = '  只要 mp4 视频  ';
  await sb.aiGenerate();
  await flush();
  check('生成时持久化上次意图（trim 后写入 /_cfg）',
    cfgBodies.some(function (b) { return b.ai_last_intent === '只要 mp4 视频'; }),
    JSON.stringify(cfgBodies));
  check('生成后 AI_LAST_INTENT 更新', sb.AI_LAST_INTENT === '只要 mp4 视频');

  /* 存为常用：入库 + 整表持久化；重复不入库；空意图弹提醒 */
  sb.document.getElementById('aiIntent').value = '只要 mp4，去掉前缀改名';
  await sb.aiIntentSaveCur();
  await flush();
  check('存为常用：入库并整表持久化',
    sb.AI_INTENTS.indexOf('只要 mp4，去掉前缀改名') >= 0
      && cfgBodies.some(function (b) {
        return Array.isArray(b.ai_intents)
          && b.ai_intents.indexOf('只要 mp4，去掉前缀改名') >= 0;
      })
      && sb.document.getElementById('aiResult').innerHTML.indexOf('已存为常用意图') >= 0,
    JSON.stringify(cfgBodies));
  var nBefore = sb.AI_INTENTS.length;
  await sb.aiIntentSaveCur();
  await flush();
  check('重复存为常用：不入库，提示已在列表',
    sb.AI_INTENTS.length === nBefore
      && sb.document.getElementById('aiResult').innerHTML.indexOf('已经在常用列表') >= 0);
  sb.document.getElementById('aiIntent').value = '';
  var pEmpty = sb.aiIntentSaveCur();
  await answerDialog(sb, true);
  await pEmpty;
  check('空意图存常用：弹「先写好一句话规则」提醒',
    lastDialogMsg(sb).indexOf('请先写好') >= 0);

  /* 卡片管理：添加（应答 trim / 取消不入库）、编辑、删除 */
  var pAdd = sb.aiIntentAdd();
  check('意图输入弹窗：3 行高 + 意图占位文案（覆盖 JSON 默认占位）',
    sb.document.getElementById('cfmInput').rows === 3
      && String(sb.document.getElementById('cfmInput').placeholder).indexOf('mp4') >= 0);
  await answerDialog(sb, '  新的常用意图  ');
  await pAdd;
  await flush();
  check('添加常用意图：trim 入库并持久化',
    sb.AI_INTENTS.indexOf('新的常用意图') >= 0
      && cfgBodies.some(function (b) {
        return Array.isArray(b.ai_intents) && b.ai_intents.indexOf('新的常用意图') >= 0;
      }));
  var nBefore2 = sb.AI_INTENTS.length;
  var pCancel = sb.aiIntentAdd();
  await answerDialog(sb, null);
  await pCancel;
  check('添加常用意图：取消不入库', sb.AI_INTENTS.length === nBefore2);
  var pEdit = sb.aiIntentEdit(sb.AI_INTENTS.indexOf('只要 mp4 视频'));
  await answerDialog(sb, '改名后的意图');
  await pEdit;
  await flush();
  check('编辑常用意图：新值替换旧值',
    sb.AI_INTENTS.indexOf('改名后的意图') >= 0 && sb.AI_INTENTS.indexOf('只要 mp4 视频') < 0);
  var nBefore3 = sb.AI_INTENTS.length;
  var pDel = sb.aiIntentDel(sb.AI_INTENTS.indexOf('改名后的意图'));
  await answerDialog(sb, true);
  await pDel;
  await flush();
  var lastIntentsPost = null;
  cfgBodies.forEach(function (b) { if (Array.isArray(b.ai_intents)) lastIntentsPost = b; });
  check('删除常用意图：出库并整表持久化',
    sb.AI_INTENTS.indexOf('改名后的意图') < 0 && sb.AI_INTENTS.length === nBefore3 - 1
      && lastIntentsPost && lastIntentsPost.ai_intents.indexOf('改名后的意图') < 0);
}

/* 用例 36：AI 仅预览 —— 临时覆盖不写任务字段、子目录导航覆盖持续生效、
   预览工具条（应用到任务 / 重新生成回表单且预填意图）、普通预览无 AI 工具条 */
async function test36_aiPreviewOnly() {
  console.log('[用例36] AI 仅预览：临时覆盖 / 工具条应用 / 重新生成 / 普通预览无工具条');
  var previewBodies = [];
  var routes = [
    { url: '/quark/preview', body: function (url, opts) {
        previewBodies.push(JSON.parse((opts && opts.body) || '{}'));
        return { ok: true, list: [
          { name: 'EP01.mp4', dir: false, match: true, re_name: 'E01.mp4' },
          { name: '第四季', dir: true, match: false }
        ], paths: [], total: 2, matched: 1, dir_count: 0, savepath: '/影视/测试剧' };
      } },
    { url: '/ai/regex', body: { ok: true, pattern: '\\.mp4$', replace: '{E}.{EXT}' } },
  ];
  var sb = loadPage({ fetch: fetchRouter(routes) });
  fillCommonForm(sb);
  var err = null;
  try { await sb.aiRegexTask(0); } catch (e) { err = e; }
  await flush();
  check('aiRegexTask 正常完成', !err, err && err.stack);
  sb.document.getElementById('aiIntent').value = '只要 mp4';
  await sb.aiGenerate();
  await flush();
  var rhtml = sb.document.getElementById('aiResult').innerHTML;
  check('结果区含「仅预览」按钮', rhtml.indexOf('aiPreviewOnly()') >= 0, rhtml);

  /* 仅预览：请求带临时正则、任务字段不写入、弹窗切任务预览并带 AI 工具条 */
  try { await sb.aiPreviewOnly(); } catch (e) { err = e; }
  await flush();
  check('aiPreviewOnly 正常完成', !err, err && err.stack);
  check('预览请求使用 AI 正则（临时覆盖）',
    previewBodies.length === 2 && previewBodies[1].task.pattern === '\\.mp4$'
    && previewBodies[1].task.replace === '{E}.{EXT}',
    JSON.stringify(previewBodies[1] && previewBodies[1].task));
  check('任务字段未被写入', sb.state.tasklist[0].pattern !== '\\.mp4$',
    JSON.stringify(sb.state.tasklist[0]));
  var phtml = sb.document.getElementById('modalBody').innerHTML;
  check('预览弹窗含 AI 工具条与“尚未写入任务”提示',
    phtml.indexOf('aiApplyOverride()') >= 0 && phtml.indexOf('aiBackToForm()') >= 0
    && phtml.indexOf('尚未写入任务') >= 0, phtml.slice(-400));
  check('弹窗标题切为任务预览',
    sb.document.getElementById('modalTitle').textContent === '任务预览');

  /* 子目录导航：覆盖持续生效（不回退成任务旧正则） */
  try { await sb.pvFetch(0, 'dsub'); } catch (e) { err = e; }
  await flush();
  check('进入子目录后覆盖仍生效',
    previewBodies.length === 3 && previewBodies[2].task.pattern === '\\.mp4$'
    && previewBodies[2].fid === 'dsub',
    JSON.stringify(previewBodies[2] && previewBodies[2].task));

  /* 重新生成：带着当前意图回 AI 弹窗 */
  sb.aiBackToForm();
  var fhtml = sb.document.getElementById('modalBody').innerHTML;
  check('回到 AI 弹窗且预填当前意图',
    fhtml.indexOf('id="aiIntent"') >= 0
    && sb.document.getElementById('aiIntent').value === '只要 mp4',
    sb.document.getElementById('aiIntent').value);

  /* 再次仅预览 → 应用到任务：写入字段并转为普通预览（工具条消失） */
  await sb.aiPreviewOnly();
  await flush();
  try { await sb.aiApplyOverride(); } catch (e) { err = e; }
  await flush();
  check('aiApplyOverride 正常完成', !err, err && err.stack);
  check('应用后任务 pattern/replace 已回写',
    sb.state.tasklist[0].pattern === '\\.mp4$'
    && sb.state.tasklist[0].replace === '{E}.{EXT}',
    JSON.stringify(sb.state.tasklist[0]));
  check('应用后预览不再带 AI 工具条',
    sb.document.getElementById('modalBody').innerHTML.indexOf('aiApplyOverride()') < 0);

  /* 普通预览入口：无 AI 工具条、无“尚未写入任务”提示 */
  try { await sb.previewTask(0); } catch (e) { err = e; }
  await flush();
  var nhtml = sb.document.getElementById('modalBody').innerHTML;
  check('普通预览无 AI 工具条',
    nhtml.indexOf('aiApplyOverride()') < 0 && nhtml.indexOf('尚未写入任务') < 0);
}

/* 用例 37：AI 影视识别 —— aiTmdbTask 读取分享文件名（正则置空，读取失败
 * 不挡识别）、/ai/tmdb 请求体带任务名与文件名、结果渲染（识别摘要、季核对
 * 结论、tmdb 徽章、三字段预览行、逐项应用/应用选中/重新生成按钮）、
 * tmdbApplyField 单独回写所选字段、tmdbApply 按勾选回写（候选无分组时清掉旧
 * group）、AI 卡片有路径格式/识别提示词输入框、无链接任务直接用任务名识别
 * （剧集路径含 Season）、按意图生成徽章 + 预览改名（tmdbPreview 临时覆盖
 * 正则/任务名/季/偏移不写任务，工具条 tmdbApplyOverride 应用）、错误路径
 * （ok:false 可读提示 / 网络异常 / 无标题无链接前置提醒） */
async function test37_aiTmdbRecognize() {
  console.log('[用例37] AI 影视识别：读文件名 → TMDB 匹配 → 填入保存路径');
  var previewBodies = [];
  var tmdbBodies = [];
  var routes = [
    { url: '/quark/preview', body: function (url, opts) {
        previewBodies.push(JSON.parse((opts && opts.body) || '{}'));
        return { ok: true, list: [
          { name: '流浪地球.2019.2160p.WEB-DL.mkv', dir: false, match: true },
          { name: '海报.jpg', dir: false, match: false }
        ], paths: [], total: 2 };
      } },
    { url: '/ai/tmdb', body: function (url, opts) {
        tmdbBodies.push(JSON.parse((opts && opts.body) || '{}'));
        return { ok: true,
          extracted: { name: '流浪地球', year: '2019', type: 'movie', season: 1, group: '科幻电影' },
          steps: ['AI 提取片名：《流浪地球》电影（2019）',
            'TMDB 搜索「流浪地球」（2019 年）：找到 2 个候选'],
          results: [
            { tmdb_id: 390043, name: '流浪地球', year: '2019', type: 'movie', group: '科幻电影',
              taskname: '流浪地球 (2019)',
              savepath: '/电影/流浪地球 (2019) [tmdbid-390043]/' },
            { tmdb_id: 693134, name: '流浪地球2', year: '2023', type: 'movie', group: '科幻电影',
              taskname: '流浪地球2 (2023)',
              savepath: '/电影/流浪地球2 (2023) [tmdbid-693134]/' }
          ] };
      } },
  ];
  var sb = loadPage({ fetch: fetchRouter(routes) });
  fillCommonForm(sb);
  sb.AI_INTENTS = ['只要 mp4 视频', '保留季数集数'];
  var err = null;
  var p1 = sb.aiTmdbTask(0);
  for (var w = 0; w < 60 && !sb.cfmResolveFn; w++) await flush(5);
  var chipHtml = sb.document.getElementById('cfmChips').innerHTML;
  check('意图弹窗：常用意图快捷按钮渲染（preset-chip）',
    chipHtml.indexOf('preset-chip') >= 0 && chipHtml.indexOf('只要 mp4 视频') >= 0
      && chipHtml.indexOf('保留季数集数') >= 0, chipHtml);
  sb.cfmChipPick(0);
  check('点选常用意图：填入输入框',
    sb.document.getElementById('cfmInput').value === '只要 mp4 视频');
  sb.cfmResolve(true);
  try { await p1; } catch (e) { err = e; }
  await flush();
  check('aiTmdbTask 正常完成（不抛异常）', !err, err && err.stack);
  check('识别前意图弹窗：点选的意图随 /ai/tmdb 请求体传给中继',
    tmdbBodies.length === 1 && tmdbBodies[0].intent === '只要 mp4 视频',
    JSON.stringify(tmdbBodies[0] || {}));
  check('读取文件名走 /quark/preview 且 pattern/replace 置空',
    previewBodies.length === 1 && previewBodies[0].task.pattern === ''
      && previewBodies[0].task.replace === '',
    JSON.stringify(previewBodies[0] && previewBodies[0].task));
  check('/ai/tmdb 请求体带任务名与文件名（含非视频文件）',
    tmdbBodies.length === 1 && tmdbBodies[0].taskname === '测试剧'
      && tmdbBodies[0].names.length === 2
      && tmdbBodies[0].names[0] === '流浪地球.2019.2160p.WEB-DL.mkv',
    JSON.stringify(tmdbBodies[0] || {}));
  check('弹窗标题为「AI 影视识别」',
    sb.document.getElementById('modalTitle').textContent === 'AI 影视识别');
  var html = sb.document.getElementById('modalBody').innerHTML;
  check('结果渲染：识别摘要（片名 / 电影 / 年份）',
    html.indexOf('流浪地球') >= 0 && html.indexOf('电影') >= 0 && html.indexOf('2019') >= 0,
    html);
  check('结果渲染：tmdb 徽章 + 规范路径 + 每条候选可选用',
    html.indexOf('tmdb-390043') >= 0
      && html.indexOf('/电影/流浪地球 (2019) [tmdbid-390043]/') >= 0
      && html.indexOf('tmdbApply(0)') >= 0 && html.indexOf('tmdbApply(1)') >= 0,
    html);
  check('结果渲染：候选三字段预览行（任务名称/任务分组/保存路径）',
    html.indexOf('任务名称') >= 0 && html.indexOf('<b>流浪地球 (2019)</b>') >= 0
      && html.indexOf('任务分组') >= 0 && html.indexOf('<b>科幻电影</b>') >= 0
      && html.indexOf('保存路径') >= 0, html);
  check('结果渲染：逐项应用 + 应用选中按钮',
    html.indexOf("tmdbApplyField(0, 'taskname')") >= 0
      && html.indexOf("tmdbApplyField(0, 'savepath')") >= 0
      && html.indexOf('应用选中') >= 0
      && html.indexOf('全部应用') < 0, html);
  check('结果渲染：字段行带勾选框且默认全选',
    html.indexOf('type="checkbox"') >= 0
      && html.indexOf("tmdbToggle(0, 'taskname'") >= 0
      && html.split('type="checkbox"').length === html.split(' checked').length, html);
  check('结果渲染：应用选中与重新生成同排等宽按钮',
    html.indexOf('重新生成') >= 0 && html.indexOf('aiTmdbTask(0)') >= 0
      && html.indexOf('display:flex;gap:8px;margin:6px 0 0') >= 0, html);
  check('结果渲染：结果弹窗不再展示识别流程（步骤条只在等待弹窗）',
    html.indexOf('class="steps"') < 0 && html.indexOf('识别过程：') < 0, html);
  var wh = sb.tmdbStepsHtml(2);
  check('等待动画：tmdbStepsHtml 按进度点亮（done/cur/未到）',
    wh.indexOf('done') >= 0 && wh.indexOf('cur') >= 0
      && wh.indexOf('TMDB 获取结果') >= 0 && wh.indexOf('AI 识别') >= 0, wh);
  check('结果渲染：每个候选带 TMDB 链接按钮（movie 类型）',
    html.indexOf('themoviedb.org/movie/390043') >= 0
      && html.indexOf('themoviedb.org/movie/693134') >= 0, html);
  check('结果渲染：摘要带分组徽章', html.indexOf('科幻电影') >= 0, html);
  check('结果渲染：中继未返回 regex 时不渲染正则行',
    html.indexOf('匹配表达式') < 0 && html.indexOf('替换模板') < 0, html);
  check('结果渲染：无 regex 时也不渲染「预览改名」按钮',
    html.indexOf('预览改名') < 0 && html.indexOf('tmdbPreview') < 0, html);
  check('AI 卡片存在路径格式、分组规则与识别提示词输入框',
    !!sb.document.getElementById('tmdbPath') && !!sb.document.getElementById('tmdbGroupRule')
      && !!sb.document.getElementById('tmdbPrompt'),
    'tmdbPath/tmdbGroupRule/tmdbPrompt 缺失');

  /* 逐项应用：只回写所选字段，其余不动，弹窗不关闭 */
  sb.state.tasklist[0].group = '旧分组';
  var spBefore = sb.state.tasklist[0].savepath;
  sb.tmdbApplyField(1, 'taskname');
  check('tmdbApplyField：仅任务名称回写，分组与路径不动、弹窗保持打开',
    sb.state.tasklist[0].taskname === '流浪地球2 (2023)'
      && sb.state.tasklist[0].group === '旧分组'
      && sb.state.tasklist[0].savepath === spBefore
      && sb.document.getElementById('modalBody').innerHTML.indexOf('已应用 ✓') >= 0,
    JSON.stringify(sb.state.tasklist[0]));
  sb.tmdbApplyField(1, 'group');
  check('tmdbApplyField：单独应用分组',
    sb.state.tasklist[0].group === '科幻电影', JSON.stringify(sb.state.tasklist[0]));

  /* 全部应用第二候选：一次回写任务名称 + 分组 + 保存路径 */
  sb.tmdbApply(1);
  check('tmdbApply：所选候选的规范路径回写任务 savepath',
    sb.state.tasklist[0].savepath === '/电影/流浪地球2 (2023) [tmdbid-693134]/',
    JSON.stringify(sb.state.tasklist[0]));
  check('tmdbApply：候选任务名回写任务 taskname',
    sb.state.tasklist[0].taskname === '流浪地球2 (2023)',
    JSON.stringify(sb.state.tasklist[0]));
  check('tmdbApply：分组回写任务 group',
    sb.state.tasklist[0].group === '科幻电影', JSON.stringify(sb.state.tasklist[0]));
  check('tmdbApply：越界下标安全返回', sb.tmdbApply(9) === undefined);

  /* 勾选逻辑：取消勾选的字段不随「应用选中」回写，恢复勾选后可再应用 */
  sb.state.tasklist[0].savepath = '/旧路径';
  sb.state.tasklist[0].taskname = '手动名';
  sb.tmdbToggle(1, 'savepath', false, null);
  sb.tmdbApply(1);
  check('应用选中：未勾选的保存路径不回写',
    sb.state.tasklist[0].savepath === '/旧路径', JSON.stringify(sb.state.tasklist[0]));
  check('应用选中：已勾选的任务名称照常回写',
    sb.state.tasklist[0].taskname === '流浪地球2 (2023)', JSON.stringify(sb.state.tasklist[0]));
  sb.tmdbToggle(1, 'savepath', true, null);
  sb.tmdbApply(1);
  check('应用选中：恢复勾选后路径可再次回写',
    sb.state.tasklist[0].savepath === '/电影/流浪地球2 (2023) [tmdbid-693134]/',
    JSON.stringify(sb.state.tasklist[0]));

  /* 无分享链接：直接用任务名识别，不发 preview；剧集路径含 Season */
  var preview2 = [];
  var sb2 = loadPage({ fetch: fetchRouter([
    { url: '/quark/preview', body: function (url, opts) {
        preview2.push(JSON.parse((opts && opts.body) || '{}'));
        return { ok: true, list: [
          { name: '第13集.mp4', dir: false, match: true, re_name: '测试剧.S01E13.mp4' }
        ], paths: [], total: 1, matched: 1, dir_count: 0 };
      } },
    { url: '/ai/tmdb', body: { ok: true,
      extracted: { name: '测试剧', year: '2021', type: 'tv', season: 2 },
      steps: ['AI 提取片名：《测试剧》剧集（2021）',
        '正则自检警告：「第13集.mp4」提取集号 13 加偏移 +12=25，超出第1季共12集'],
      season_check: { tmdb_id: 123, season: 1, ep_offset: 12, reason: '文件名集号为绝对集数编号' },
      regex: { pattern: '.*\.(mp4|mkv)$', replace: '{TASKNAME}.{SXX}E{E}.{EXT}' },
      intent: '视频和字幕都重命名成「任务名 SxxExx.扩展名」格式',
      results: [{ tmdb_id: 123, name: '测试剧', year: '2020', type: 'tv', checked: true,
        taskname: '测试剧',
        savepath: '/剧集/测试剧 (2020) [tmdbid-123]/Season 01/' }] } },
  ]) });
  sb2.state.tasklist.push({ taskname: '测试剧 第二季', shareurl: '', savepath: '/t',
    pattern: '', replace: '' });
  var p2 = sb2.aiTmdbTask(0);
  await answerDialog(sb2, true);
  await p2;
  await flush();
  check('无链接任务：不发 preview 请求，直接识别',
    preview2.length === 0, JSON.stringify(preview2));
  var html2 = sb2.document.getElementById('modalBody').innerHTML;
  check('剧集渲染：摘要含「剧集 第2季」（第一轮提取）',
    html2.indexOf('剧集 第2季') >= 0, html2);
  check('剧集渲染：季核对结论（修正为第1季 + 已核对徽章）',
    html2.indexOf('季核对为第1季') >= 0
      && html2.indexOf('✓ 季已核对') >= 0, html2);
  check('剧集渲染：集数偏移结论（+12）',
    html2.indexOf('集数偏移 +12') >= 0, html2);
  check('剧集渲染：路径用核对后的 Season 01（补零）',
    html2.indexOf('/Season 01/') >= 0, html2);
  check('一体化渲染：候选带匹配表达式/替换模板行（可单独应用）',
    html2.indexOf('匹配表达式') >= 0 && html2.indexOf('替换模板') >= 0
      && html2.indexOf("tmdbApplyField(0, 'pattern')") >= 0
      && html2.indexOf('{TASKNAME}.{SXX}E{E}.{EXT}') >= 0, html2);
  check('一体化渲染：「预览改名」按钮保留 + 意图括注不再渲染',
    html2.indexOf('已按意图') < 0
      && html2.indexOf('任务名 SxxExx.扩展名') < 0
      && html2.indexOf('tmdbPreview(0)') >= 0, html2);
  check('结果渲染：摘要一行带核对与正则结论（季核对第1季 + 强制季号 + 偏移 + 正则已生成）',
    html2.indexOf('季核对为第1季') >= 0 && html2.indexOf('集数偏移 +12') >= 0
      && html2.indexOf('强制季号 1') >= 0
      && html2.indexOf('改名正则已生成') >= 0, html2);
  check('结果渲染：自检警告保留为短警告条',
    html2.indexOf('正则自检警告') >= 0 && html2.indexOf('识别过程：') < 0, html2);

  /* 候选无分组：应用后清掉任务旧 group */
  sb2.tmdbApply(0);
  check('tmdbApply：剧集候选任务名回写（仅片名，不带第n季）',
    sb2.state.tasklist[0].taskname === '测试剧',
    JSON.stringify(sb2.state.tasklist[0]));
  check('tmdbApply：候选无分组时清掉旧 group',
    sb2.state.tasklist[0].group === undefined, JSON.stringify(sb2.state.tasklist[0]));
  check('tmdbApply：季核对回写强制季与集数偏移到任务',
    sb2.state.tasklist[0].season === 1 && sb2.state.tasklist[0].ep_offset === 12,
    JSON.stringify(sb2.state.tasklist[0]));
  check('tmdbApply：一体化正则回写任务 pattern/replace',
    sb2.state.tasklist[0].pattern === '.*\.(mp4|mkv)$'
      && sb2.state.tasklist[0].replace === '{TASKNAME}.{SXX}E{E}.{EXT}',
    JSON.stringify(sb2.state.tasklist[0]));

  /* 覆盖确认：任务已有手写正则时先确认再覆盖；取消则保留手写正则 */
  sb2.state.tasklist[0].pattern = '手工\.mp4$';
  sb2.state.tasklist[0].replace = '手工.{EXT}';
  sb2.tmdbApply(0);
  await answerDialog(sb2, true);
  await flush();
  check('tmdbApply：确认后覆盖手写正则',
    sb2.state.tasklist[0].pattern === '.*\.(mp4|mkv)$'
      && sb2.state.tasklist[0].replace === '{TASKNAME}.{SXX}E{E}.{EXT}',
    JSON.stringify(sb2.state.tasklist[0]));
  sb2.state.tasklist[0].pattern = '手工\.mp4$';
  sb2.state.tasklist[0].replace = '手工.{EXT}';
  sb2.tmdbApply(0);
  await answerDialog(sb2, false);
  await flush();
  check('tmdbApply：取消覆盖时保留手写正则',
    sb2.state.tasklist[0].pattern === '手工\.mp4$'
      && sb2.state.tasklist[0].replace === '手工.{EXT}',
    JSON.stringify(sb2.state.tasklist[0]));

  /* 预览改名：识别结果临时覆盖任务预览（正则/任务名/季/偏移），不写回任务字段 */
  sb2.state.tasklist[0].shareurl = 'https://pan.quark.cn/s/pvtest1';
  sb2.state.tasklist[0].taskname = '手动名';
  sb2.state.cookies.push('__uid=1; __puus=x');
  var err2 = null;
  try { await sb2.tmdbPreview(0); } catch (e) { err2 = e; }
  await flush();
  var pvB = preview2[preview2.length - 1];
  check('tmdbPreview 正常完成且发起预览请求',
    !err2 && preview2.length === 1, (err2 && err2.stack) || JSON.stringify(preview2));
  check('预览请求：正则/任务名/季/偏移全部临时覆盖',
    pvB && pvB.task.pattern === '.*\.(mp4|mkv)$'
      && pvB.task.replace === '{TASKNAME}.{SXX}E{E}.{EXT}'
      && pvB.task.taskname === '测试剧'
      && pvB.task.season === 1 && pvB.task.ep_offset === 12,
    JSON.stringify(pvB && pvB.task));
  check('任务字段未被写入（手动名与手写正则保留）',
    sb2.state.tasklist[0].taskname === '手动名'
      && sb2.state.tasklist[0].pattern === '手工\.mp4$'
      && sb2.state.tasklist[0].replace === '手工.{EXT}',
    JSON.stringify(sb2.state.tasklist[0]));
  var pvHtml = sb2.document.getElementById('modalBody').innerHTML;
  check('预览弹窗：识别工具条（应用到任务/重新生成）与「尚未写入任务」提示',
    pvHtml.indexOf('tmdbApplyOverride()') >= 0
      && pvHtml.indexOf('aiTmdbTask(0)') >= 0
      && pvHtml.indexOf('尚未写入任务') >= 0,
    pvHtml.slice(-300));

  /* 工具条应用：等价「全部应用」（覆盖手写正则需确认） */
  sb2.tmdbApplyOverride();
  await answerDialog(sb2, true);
  await flush();
  check('tmdbApplyOverride：确认后识别正则回写任务',
    sb2.state.tasklist[0].pattern === '.*\.(mp4|mkv)$'
      && sb2.state.tasklist[0].replace === '{TASKNAME}.{SXX}E{E}.{EXT}'
      && sb2.state.tasklist[0].taskname === '测试剧',
    JSON.stringify(sb2.state.tasklist[0]));

  /* 错误路径 1：ok:false → 弹窗显示上游 message */
  var sb3 = loadPage({ fetch: fetchRouter([
    { url: '/ai/tmdb', body: { ok: false, message: 'TMDB API Key 尚未配置：请到「AI 助手」卡片填写' } },
  ]) });
  sb3.state.tasklist.push({ taskname: 'T3', shareurl: '', savepath: '/t3', pattern: '', replace: '' });
  var p3 = sb3.aiTmdbTask(0);
  await answerDialog(sb3, true);
  await p3;
  await flush();
  check('ok:false：弹窗显示可读提示（含卡片指引）',
    sb3.document.getElementById('modalBody').innerHTML.indexOf('尚未配置') >= 0
      && sb3.document.getElementById('modalBody').innerHTML.indexOf('res-hero err') >= 0);

  /* 错误路径 2：网络异常 → 请求失败提示 */
  var sb4 = loadPage({ fetch: fetchRouter([
    { url: '/ai/tmdb', reject: '网络断了' },
  ]) });
  sb4.state.tasklist.push({ taskname: 'T4', shareurl: '', savepath: '/t4', pattern: '', replace: '' });
  var p4 = sb4.aiTmdbTask(0);
  await answerDialog(sb4, true);
  await p4;
  await flush();
  check('网络异常：弹窗显示请求失败提示',
    sb4.document.getElementById('modalBody').innerHTML.indexOf('请求失败') >= 0);

  /* 错误路径 3：无链接且无任务名 → 前置提醒，不发请求 */
  var sb5 = loadPage();
  sb5.state.tasklist.push({ taskname: '', shareurl: '', savepath: '/t5', pattern: '', replace: '' });
  var p5 = sb5.aiTmdbTask(0);
  await answerDialog(sb5, true);
  await p5;
  check('无链接无任务名：前置提醒（不发请求）',
    lastDialogMsg(sb5).indexOf('分享链接或任务名') >= 0);
}

/* ---------- 执行 ---------- */
console.log('夸克配置工具 · 页面逻辑自检（源文件：qas_config_builder.html）\n');
const allTests = [test1_validateNoThrow, test2_duplicateName, test3_regressionSimulation,
  test4_tasknamePlaceholder, test5_enddate, test6_emptyOverwriteWarnings, test7_badRegex,
  test8_renderPreview, test9_presetDispatch, test10_readFilterPresets,
  test11_previewBodyMergesPresets, test12_singleRunHelpers, test13_cronManagement,
  test14_cronCreateAndTagFilter, test15_formInteraction, test16_cookieManagement,
  test17_importResetCopy, test18_validateAndBuildExtras, test19_pushToQlPaths,
  test20_qlConnection, test21_previewAndLogErrors, test22_syncScriptsAndRunTask,
  test23_clipboardTask, test24_magicRegexRenderSafety, test25_cronRunOnceShowsLog,
  test26_autoCronRefreshOnBoot, test27_singleCronOnce, test28_tabSwitchAndCardCollapse,
  test29_fabPush, test30_runOnceConfigDiff, test31_fabGroup, test32_taskSearchAndGroup,
  test33_additionEditor, test34_aiRegexAssistant, test35_aiIntentPresets,
  test36_aiPreviewOnly, test37_aiTmdbRecognize];

(async function run() {
  for (const t of allTests) {
    await t();
    console.log('');
  }
  if (failed) {
    console.log('结果：' + failed + ' 项 FAIL —— 页面改动引入了回归，请先修复再发布');
    process.exit(1);
  }
  console.log('结果：全部 PASS —— 页面逻辑行为与基线一致');
})().catch(function (e) {
  console.error('自检运行器异常：', e);
  process.exit(1);
});
