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
 *
 * 中继（qas_relay.py）的对应自检见 tests/qas_relay_test.py。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ---------- 极简 DOM 替身 ---------- */
function makeElement() {
  return {
    value: '', textContent: '', innerHTML: '', className: 'status', checked: false,
    style: {},
    classList: {
      add() {}, remove() {}, toggle() {}, contains() { return false; },
    },
    addEventListener() {}, focus() {}, select() {}, scrollIntoView() {},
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
  check('统计徽章含“命中转存 4”', html.indexOf('命中转存 4') >= 0);
  check('统计徽章含“重名跳过 1”', html.indexOf('重名跳过 1') >= 0);
  check('统计徽章含“不转存 1”', html.indexOf('不转存 1') >= 0);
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

/* ---------- 执行 ---------- */
console.log('夸克配置工具 · 页面逻辑自检（源文件：qas_config_builder.html）\n');
const allTests = [test1_validateNoThrow, test2_duplicateName, test3_regressionSimulation,
  test4_tasknamePlaceholder, test5_enddate, test6_emptyOverwriteWarnings, test7_badRegex,
  test8_renderPreview, test9_presetDispatch, test10_readFilterPresets,
  test11_previewBodyMergesPresets, test12_singleRunHelpers];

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
