# !/usr/bin/env python3
# -*- coding: utf-8 -*-
"""夸克自动转存 · 配置工具本地中继

职责：
  1. 提供 qas_config_builder.html
  2. 把页面的 /ql/* 请求转发到青龙 {base}/open/*（同源，避免跨域）
  3. 读写同目录 qas_push.json（青龙地址与凭据，跟着文件夹走）
  4. 同步本地运行体目录（../quark-auto-save-ql）到青龙：GET /_qlfiles、GET /_qlfile
  5. 正则预览：POST /quark/preview（服务端调夸克接口 + 跑正则，绕过跨域）
  6. AI 正则生成：POST /ai/regex（分享文件名 + 意图交给 OpenAI 兼容端点，key 只存本地 qas_push.json）
  7. AI 影视识别：POST /ai/tmdb（AI 提取片名 → TMDB 查 ID → 第二轮核对季号并按规则判定分组 → 生成刮削规范保存路径）
  8. 关闭页面后自动退出

仅用标准库，不依赖 requests。
"""
import os
import re
import json
import time
import hashlib
import datetime
import threading
import webbrowser
import urllib.parse
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = os.path.join(HERE, "qas_config_builder.html")
CFG_FILE = os.path.join(HERE, "qas_push.json")

HOST = "127.0.0.1"
START_PORT = 8793
MAX_TRIES = 20
IDLE_EXIT_MS = 180000  # 心跳断多久算浏览器已关（后台标签页 setInterval 会被节流到 1 分钟）
BYE_EXIT_MS = 6000  # 收到 pagehide 后等这么久；期间有新请求（如刷新页面）则取消
PROXY_TIMEOUT = 15
PREVIEW_TIMEOUT = 30  # 夸克接口（分享列表可能分页多次）
AI_TIMEOUT = 60  # AI 生成较慢，允许较长的有限等待（必须有超时）
AI_MAX_NAMES = 60  # 喂给 AI 的文件名上限，超出截断省 token
TMDB_TIMEOUT = 15  # TMDB 搜索接口（必须有超时）
TMDB_PROXY = ""  # TMDB 专用代理（如 http://127.0.0.1:7890）；空=不走代理
TMDB_KEY = ""  # 当前请求所用的 TMDB key（v4 token 时 _tmdb_get 自动改走 Bearer 头）

# 运行体目录（中继的兄弟目录），脚本同步功能的文件来源
QL_DIR = os.path.normpath(os.path.join(HERE, "..", "quark-auto-save-ql"))
BINARY_EXTS = {".so", ".pyc"}  # 这些文件走文本接口会损坏，同步时跳过
SKIP_DIRS = {"__pycache__", ".git"}

QUARK_PC = "https://drive-pc.quark.cn"
QUARK_APP = "https://drive-m.quark.cn"
QUARK_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) quark-cloud-drive/3.14.2 Chrome/112.0.5615.165 "
    "Electron/24.1.3.8 Safari/537.36 Channel/pckk_other_ch"
)

DEFAULT_CFG = {
    # 注意：只填域名和端口，不要带 /crontab 等前端路径，API 在根路径 /open/*
    # 凭据不写在代码里，请在页面"青龙连接"中填写，保存后会存入同目录 qas_push.json
    "base": "",
    "cid": "",
    "cs": "",
    "path": "quark-auto-save-ql",
    "file": "quark_config.json",
    "cron": "",
    "restart": True,
    # AI 助手（OpenAI 兼容端点；默认智谱 glm-4-flash 免费，
    # 换 DeepSeek 等只需改 ai_url/ai_model，key 只存本地不暴露给网页）
    "ai_url": "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    "ai_key": "",
    "ai_model": "glm-4-flash",
    # 常用意图预设与最近一次意图（页面分批保存，走 /_cfg 增量合并）
    "ai_intents": [],
    "ai_last_intent": "",
    # 自定义系统提示词：留空回退内置 AI_SYSTEM_PROMPT
    "ai_prompt": "",
    # TMDB 影视识别（www.themoviedb.org 免费注册 API Key；
    # 国内直连不稳可把 tmdb_url 换成可用镜像，key 只存本地不暴露给网页）
    "tmdb_key": "",
    "tmdb_url": "https://api.themoviedb.org",
    # TMDB 专用代理（如 http://127.0.0.1:7890）；留空不走代理，仅作用于 TMDB 请求
    "tmdb_proxy": "",
    # 保存路径模板：占位符 {类型} {片名} {年份} {分组} {tmdb} {季}，空段自动清理
    "tmdb_path": "/{类型}/{片名} ({年份}) [tmdbid-{tmdb}]/{季}",
    # 分组生成规则：AI 按此规则产出 group；留空回退内置五分类
    "tmdb_group_rule": "",
    # 识别提示词：留空回退内置 TMDB_SYSTEM_PROMPT（可自定义分组等规则）
    "tmdb_prompt": "",
}

last_seen = time.time()
bye_at = 0.0
closing = False
httpd = None


def read_cfg():
    cfg = dict(DEFAULT_CFG)
    try:
        with open(CFG_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            cfg.update(data)
    except (FileNotFoundError, json.JSONDecodeError):
        pass
    return cfg


def write_cfg(data):
    # 从现有文件内容增量合并：页面各卡片（青龙/AI）分批只存自己的字段时，
    # 不会把其他卡片已写入的字段清掉
    merged = read_cfg()
    if isinstance(data, dict):
        merged.update(data)
    with open(CFG_FILE, "w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, indent=2)
    return merged


# ============================================================
# 脚本同步：列出本地运行体文件
# ============================================================
def ql_local_files():
    out = []
    for root, dirs, names in os.walk(QL_DIR):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for n in names:
            full = os.path.join(root, n)
            rel = os.path.relpath(full, QL_DIR).replace("\\", "/")
            ext = os.path.splitext(n)[1].lower()
            binary = ext in BINARY_EXTS
            sha = ""
            if not binary:
                with open(full, "rb") as f:
                    sha = hashlib.sha256(f.read()).hexdigest()
            out.append({
                "p": rel,
                "size": os.path.getsize(full),
                "sha256": sha,
                "binary": binary,
            })
    out.sort(key=lambda x: x["p"])
    return out


def ql_file_abs(rel):
    """把相对路径（/ 分隔）解析成运行体目录内的绝对路径；非法返回 None"""
    parts = rel.replace("\\", "/").split("/")
    if not rel or ".." in parts:
        return None
    full = os.path.normpath(os.path.join(QL_DIR, *parts))
    try:
        if os.path.commonpath([full, QL_DIR]) != QL_DIR:
            return None
    except ValueError:
        return None
    return full if os.path.isfile(full) else None


# ============================================================
# 正则预览：夸克接口调用（移植自上游 quark_auto_save.py 的 Quark 类）
# ============================================================
def quark_mparam(cookie):
    kps = re.search(r"(?<!\w)kps=([a-zA-Z0-9%+/=]+)[;&]?", cookie)
    sign = re.search(r"(?<!\w)sign=([a-zA-Z0-9%+/=]+)[;&]?", cookie)
    vcode = re.search(r"(?<!\w)vcode=([a-zA-Z0-9%+/=]+)[;&]?", cookie)
    if kps and sign and vcode:
        return {
            "kps": kps.group(1).replace("%25", "%"),
            "sign": sign.group(1).replace("%25", "%"),
            "vcode": vcode.group(1).replace("%25", "%"),
        }
    return None


def quark_request(cookie, method, url, params=None, data=None):
    params = dict(params or {})
    headers = {
        "cookie": cookie,
        "content-type": "application/json",
        "user-agent": QUARK_UA,
    }
    mparam = quark_mparam(cookie)
    # 移动端签名参数（与上游 _send_request 同逻辑）
    if mparam and "share" in url and QUARK_PC in url:
        url = url.replace(QUARK_PC, QUARK_APP)
        params.update({
            "device_model": "M2011K2C", "entry": "default_clouddrive",
            "_t_group": "0%3A_s_vp%3A1", "dmn": "Mi%2B11", "fr": "android",
            "pf": "3300", "bi": "35937", "ve": "7.4.5.680", "ss": "411x875",
            "mi": "M2011K2C", "nt": "5", "nw": "0", "kt": "4", "pr": "ucpro",
            "sv": "release", "dt": "phone", "data_from": "ucapi",
            "kps": mparam["kps"], "sign": mparam["sign"], "vcode": mparam["vcode"],
            "app": "clouddrive", "kkkk": "1",
        })
        del headers["cookie"]
    if params:
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(params)
    body = json.dumps(data).encode("utf-8") if data is not None else None
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=PREVIEW_TIMEOUT) as r:
        return json.loads(r.read().decode("utf-8"))


def quark_extract_url(url):
    """从分享链接提取 pwd_id / passcode / pdir_fid（移植自上游 extract_url）"""
    m = re.search(r"/s/(\w+)", url)
    pwd_id = m.group(1) if m else None
    m = re.search(r"pwd=(\w+)", url)
    passcode = m.group(1) if m else ""
    paths = re.findall(r"/(\w{32})-?([^/]+)?", url)
    pdir_fid = paths[-1][0] if paths else "0"
    return pwd_id, passcode, pdir_fid


def quark_share_detail(cookie, pwd_id, stoken, pdir_fid, fetch_full=False):
    """分享文件列表（分页拉全）；fetch_full=True 时同时返回 full_path（分享根→该目录的层级）"""
    list_merge = []
    full_path = None
    page = 1
    while True:
        resp = quark_request(cookie, "GET", QUARK_PC + "/1/clouddrive/share/sharepage/detail", params={
            "pr": "ucpro", "fr": "pc", "pwd_id": pwd_id, "stoken": stoken,
            "pdir_fid": pdir_fid, "force": "0", "_page": page, "_size": "50",
            "_fetch_banner": "0", "_fetch_share": "0", "_fetch_total": "1",
            "_sort": "file_type:asc,updated_at:desc", "ver": "2",
            "fetch_share_full_path": "1" if fetch_full else "0",
        })
        if resp.get("code") != 0:
            return resp
        data = resp.get("data") or {}
        if full_path is None:
            full_path = data.get("full_path")
        chunk = data.get("list") or []
        if not chunk:
            break
        list_merge += chunk
        page += 1
        if len(list_merge) >= int((resp.get("metadata") or {}).get("_total") or 0):
            break
    out = {"code": 0, "data": {"list": list_merge}}
    if full_path is not None:
        out["data"]["full_path"] = full_path
    return out


def quark_ls_dir(cookie, pdir_fid):
    """网盘目录文件列表（分页拉全），用于判断重名"""
    list_merge = []
    page = 1
    while True:
        resp = quark_request(cookie, "GET", QUARK_PC + "/1/clouddrive/file/sort", params={
            "pr": "ucpro", "fr": "pc", "uc_param_str": "", "pdir_fid": pdir_fid,
            "_page": page, "_size": "50", "_fetch_total": "1", "_fetch_sub_dirs": "0",
            "_sort": "file_type:asc,updated_at:desc", "fetch_all_file": "1",
            "fetch_risk_file_name": "1",
        })
        if resp.get("code") != 0:
            return resp
        chunk = (resp.get("data") or {}).get("list") or []
        if not chunk:
            break
        list_merge += chunk
        page += 1
        if len(list_merge) >= int((resp.get("metadata") or {}).get("_total") or 0):
            break
    return {"code": 0, "data": {"list": list_merge}}


# ============================================================
# 正则预览：魔法正则（移植自上游 MagicRename，{I} 序号需运行时排序，预览留占位）
# ============================================================
DEFAULT_MAGIC_VARIABLE = {
    "{TASKNAME}": "",
    "{I}": 1,
    "{EXT}": [r"(?<=\.)\w+$"],
    "{CHINESE}": [r"[\u4e00-\u9fa5]{2,}"],
    "{DATE}": [
        r"(18|19|20)?\d{2}[\.\-/年]\d{1,2}[\.\-/月]\d{1,2}",
        r"(?<!\d)[12]\d{3}[01]?\d[0123]?\d",
        r"(?<!\d)[01]?\d[\.\-/月][0123]?\d",
    ],
    "{YEAR}": [r"(?<!\d)(18|19|20)\d{2}(?!\d)"],
    "{S}": [r"(?<=[Ss])\d{1,2}(?=[EeXx])", r"(?<=[Ss])\d{1,2}"],
    "{SXX}": [r"[Ss]\d{1,2}(?=[EeXx])", r"[Ss]\d{1,2}"],
    "{E}": [
        r"(?<=[Ss]\d\d[Ee])\d{1,3}",
        r"(?<=[Ee])\d{1,3}",
        r"(?<=[Ee][Pp])\d{1,3}",
        r"(?<=第)\d{1,3}(?=[集期话部篇])",
        r"(?<!\d)\d{1,3}(?=[集期话部篇])",
        r"(?!.*19)(?!.*20)(?<=[\._])\d{1,3}(?=[\._])",
        r"^\d{1,3}(?=\.\w+)",
        r"(?<!\d)\d{1,3}(?!\d)(?!$)",
    ],
    "{PART}": [
        r"(?<=[集期话部篇第])[上中下一二三四五六七八九十]",
        r"[上中下一二三四五六七八九十]",
    ],
    "{VER}": [r"[\u4e00-\u9fa5]+版"],
}


def magic_regex_conv(magic_regex, pattern, replace):
    if pattern in magic_regex:
        item = magic_regex[pattern] or {}
        pattern = item.get("pattern", pattern)
        if replace == "":
            replace = item.get("replace", "")
    return pattern, replace


def magic_sub(magic_variable, pattern, replace, file_name, season=None, ep_offset=0):
    """魔法正则、变量替换（移植自上游 MagicRename.sub；season/ep_offset 为强制季号与集数偏移）"""
    if not replace:
        return file_name
    for key, p_list in magic_variable.items():
        if key not in replace:
            continue
        match = None
        if isinstance(p_list, list) and p_list:
            for p in p_list:
                match = re.search(p, file_name)
                if match:
                    value = match.group()
                    # 强制季号：{SXX}/{S} 用指定季号覆盖文件名提取值
                    if key in ("{SXX}", "{S}") and season:
                        value = ("S%02d" % season) if key == "{SXX}" else str(season).zfill(len(value))
                    # 集数偏移：合季差值（文件名第1集实为第13集 → +12）
                    elif key == "{E}" and ep_offset:
                        value = str(int(value) + ep_offset).zfill(len(value))
                    if key == "{DATE}":
                        value = "".join(ch for ch in value if ch.isdigit())
                        value = str(datetime.datetime.now().year)[: max(0, 8 - len(value))] + value
                    replace = replace.replace(key, value)
                    break
        if key == "{TASKNAME}":
            replace = replace.replace(key, magic_variable.get("{TASKNAME}", ""))
        elif key == "{SXX}" and not match:
            replace = replace.replace(key, "S%02d" % season if season else "S01")
        elif key == "{I}":
            continue
        else:
            replace = replace.replace(key, "")
    if pattern and replace:
        file_name = re.sub(pattern, replace, file_name)
    else:
        file_name = replace
    return file_name


def magic_is_exists(filename, filename_list, ignore_ext=False):
    """判断改名后是否与目录已有文件重名（移植自上游 MagicRename.is_exists）"""
    if ignore_ext:
        filename = os.path.splitext(filename)[0]
        filename_list = [os.path.splitext(f)[0] for f in filename_list]
    m = re.search(r"\{I+\}", filename)
    if m:
        pattern = re.escape(filename).replace(re.escape(m.group()), r"\d" * m.group().count("I"))
        for fn in filename_list:
            if re.match(pattern, fn):
                return fn
        return None
    return filename if filename in filename_list else None


def quark_preview(cookie, shareurl, task, magic_regex, fid=""):
    """正则预览主流程：取分享列表 → 跑正则 → 对照保存目录已有文件；fid 指定浏览目录（空=分享链接指向的目录，"0"=分享根）"""
    pwd_id, passcode, pdir_fid = quark_extract_url(shareurl)
    if not pwd_id:
        return {"ok": False, "message": "分享链接里提取不到 pwd_id，请检查链接格式"}
    if not cookie:
        return {"ok": False, "message": "账号 cookie 为空，无法访问夸克接口"}

    st = quark_request(cookie, "POST", QUARK_PC + "/1/clouddrive/share/sharepage/token",
                       params={"pr": "ucpro", "fr": "pc"},
                       data={"pwd_id": pwd_id, "passcode": passcode})
    if st.get("status") != 200:
        return {"ok": False, "message": st.get("message") or "获取分享失败（分享可能已失效）"}
    stoken = (st.get("data") or {}).get("stoken", "")

    link_fid = pdir_fid                        # 分享链接指向的目录
    cur_fid = (fid or "").strip() or link_fid  # 当前浏览目录
    detail = quark_share_detail(cookie, pwd_id, stoken, cur_fid, fetch_full=True)
    if detail.get("code") != 0:
        return {"ok": False, "message": detail.get("message") or "获取分享内容失败"}
    share_list = (detail.get("data") or {}).get("list") or []
    # 面包屑：服务端 full_path（分享根→当前目录）；拿不到时回退用链接里的路径段
    full_path = (detail.get("data") or {}).get("full_path")
    if full_path is None:
        full_path = [{"fid": s[0], "name": s[1] or ""} for s in re.findall(r"/(\w{32})-?([^/]+)?", shareurl)]
    paths = [{"fid": (p.get("fid") or ""), "name": (p.get("file_name") or p.get("name") or "")}
             for p in (full_path or [])]

    # 保存目录已有文件名（目录不存在则视为空）
    savepath = (task.get("savepath") or "").strip()
    savepath = re.sub(r"/{2,}", "/", "/" + savepath) if savepath else "/"
    dir_names = []
    try:
        fids = quark_request(cookie, "POST", QUARK_PC + "/1/clouddrive/file/info/path_list",
                             params={"pr": "ucpro", "fr": "pc"},
                             data={"file_path": [savepath], "namespace": "0"})
        if fids.get("code") == 0 and fids.get("data"):
            save_dir_fid = fids["data"][0].get("fid")
            if save_dir_fid:
                dresp = quark_ls_dir(cookie, save_dir_fid)
                if dresp.get("code") == 0:
                    dir_names = [f.get("file_name", "") for f in (dresp.get("data") or {}).get("list") or []]
    except Exception:
        pass  # 保存目录读不到不影响主预览

    try:
        pattern, replace = magic_regex_conv(magic_regex, task.get("pattern", ""), task.get("replace", ""))
        if pattern:
            re.compile(pattern)
        if task.get("update_subdir"):
            re.compile(task["update_subdir"])
    except re.error as e:
        return {"ok": False, "message": "正则无法编译：" + str(e)}

    magic_variable = dict(DEFAULT_MAGIC_VARIABLE)
    magic_variable["{TASKNAME}"] = task.get("taskname", "")
    # 强制季号/集数偏移（合季场景；引擎 MagicRename.set_season_offset 同款语义）
    try:
        force_season = int(task.get("season") or 0)
    except (TypeError, ValueError):
        force_season = 0
    try:
        ep_offset = int(task.get("ep_offset") or 0)
    except (TypeError, ValueError):
        ep_offset = 0

    out = []
    matched = 0
    for f in share_list:
        name = f.get("file_name", "")
        isdir = bool(f.get("dir"))
        try:
            if isdir and task.get("update_subdir"):
                hit = bool(re.search(task["update_subdir"], name))
            else:
                hit = bool(pattern) and bool(re.search(pattern, name))
        except re.error as e:
            return {"ok": False, "message": "正则无法编译：" + str(e)}
        item = {"name": name, "dir": isdir, "size": f.get("size", 0), "match": hit, "fid": f.get("fid", "")}
        if hit:
            matched += 1
            re_name = name if isdir else magic_sub(magic_variable, pattern, replace, name,
                                                   season=force_season or None, ep_offset=ep_offset)
            item["re_name"] = re_name
            exists = magic_is_exists(re_name, dir_names,
                                     bool(task.get("ignore_extension")) and not isdir)
            if exists:
                item["exists"] = exists
                # 问题7：ignore_extension 模式下 exists 是去扩展名主干（上游
                # MagicRename.is_exists 的行为，保持语义不变以向后兼容）；
                # 新增 exists_full 给出已存在文件的完整文件名（含扩展名），
                # 页面用它展示，避免用户看到"已存在"却少了扩展名而困惑
                full = exists
                if bool(task.get("ignore_extension")) and not isdir:
                    for n in dir_names:
                        if os.path.splitext(n)[0] == exists:
                            full = n
                            break
                item["exists_full"] = full
        out.append(item)

    rule = {
        "pattern": task.get("pattern", "") or "",
        "replace": task.get("replace", "") or "",
        "expanded_pattern": pattern or "",
        "expanded_replace": replace or "",
        "magic": (task.get("pattern") or "") in (magic_regex or {}),
    }

    # 预设缺失警告：$ 开头的表达式没有 magic_regex 定义 → 引擎按普通正则处理（2026-12-25 事故）
    warnings = []
    pat_name = task.get("pattern") or ""
    if pat_name.startswith("$") and pat_name not in (magic_regex or {}):
        warnings.append("匹配表达式 %s 未在配置 magic_regex 中定义，引擎会把它当普通正则处理（通常匹配不到任何文件）；重新推送一次配置即可补齐内置预设" % pat_name)

    return {"ok": True, "list": out, "total": len(out), "matched": matched,
            "savepath": savepath, "dir_count": len(dir_names), "rule": rule,
            "fid": cur_fid, "link_fid": link_fid, "paths": paths, "warnings": warnings}


# ============================================================
# AI 正则生成：OpenAI 兼容端点（默认智谱 glm-4-flash 免费）
# ============================================================
AI_SYSTEM_PROMPT = (
    "你是夸克网盘自动转存工具的正则专家。引擎用 Python re 库："
    "pattern 是匹配文件名的 Python 正则（re.search 语义，raw 字符串，"
    "不要用 /pattern/flags 的 JS 写法）；replace 是 re.sub 的替换模板，"
    "可用 \\1 \\2 反向引用，也可用魔法变量：{TASKNAME}=任务名、"
    "{SXX}=季号(如 S01)、{E}=集数、{EXT}=扩展名(不含点)、{DATE}=日期、"
    "{YEAR}=年份、{PART}=部/集标记、{CHINESE}=中文片段。"
    "规则：pattern 必须能被 Python re.compile 编译；不需要改名时 replace 为空字符串。"
    "只输出一个 JSON 对象，不要任何解释：\n"
    '{"pattern": "Python正则", "replace": "替换模板或空字符串"}'
)


def _ai_chat(cfg, messages):
    """调用 OpenAI 兼容对话接口，返回 message.content 文本；异常抛给调用方"""
    body = json.dumps({
        "model": (cfg.get("ai_model") or "").strip() or "glm-4-flash",
        "messages": messages,
        "temperature": 0.2,
    }).encode("utf-8")
    url = (cfg.get("ai_url") or "").strip().rstrip("/")
    if not url.endswith("/chat/completions"):
        url += "/chat/completions"
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "content-type": "application/json",
            "authorization": "Bearer " + (cfg.get("ai_key") or "").strip(),
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=AI_TIMEOUT) as r:
        resp = json.loads(r.read().decode("utf-8"))
    content = ((resp.get("choices") or [{}])[0].get("message") or {}).get("content")
    return content if isinstance(content, str) else ""


def _ai_extract_json(text):
    """从 AI 回复中提取首个 JSON 对象（容忍 markdown 代码块与前后废话）"""
    m = re.search(r"\{[\s\S]*\}", text or "")
    if not m:
        return None
    try:
        obj = json.loads(m.group())
    except json.JSONDecodeError:
        return None
    return obj if isinstance(obj, dict) else None


def ai_regex(cfg, names, intent, taskname=""):
    """把分享文件名 + 用户意图交给 AI 生成 pattern/replace；编译失败自动带错误重试一次"""
    if not (cfg.get("ai_key") or "").strip():
        return {"ok": False, "message": "AI API Key 尚未配置：请到「AI 助手」卡片填写"}
    if not (cfg.get("ai_url") or "").strip():
        return {"ok": False, "message": "AI API 端点未配置：请到「AI 助手」卡片填写"}
    names = [str(n) for n in (names or []) if str(n).strip()]
    if not names:
        return {"ok": False, "message": "没有文件名可提供给 AI"}
    if not (intent or "").strip():
        return {"ok": False, "message": "请先用一句话描述想要的匹配规则"}

    shown = names[:AI_MAX_NAMES]
    lines = "\n".join("- " + n for n in shown)
    if len(names) > len(shown):
        lines += "\n（仅列出前 %d 个，其余文件命名规律相同）" % len(shown)
    user_msg = ("任务名：" + taskname + "\n") if taskname else ""
    user_msg += "分享文件名：\n" + lines + "\n用户意图：" + intent.strip()

    system_prompt = (cfg.get("ai_prompt") or "").strip() or AI_SYSTEM_PROMPT
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_msg},
    ]
    last_err = ""
    for _ in range(2):  # 正则编译失败 → 带错误重试一次
        try:
            content = _ai_chat(cfg, messages)
        except urllib.error.HTTPError as e:
            detail = ""
            try:
                detail = e.read().decode("utf-8", "replace")[:300]
            except Exception:
                pass
            return {"ok": False, "message": "AI 服务返回 HTTP %d：%s" % (e.code, detail or e.reason)}
        except Exception as e:
            return {"ok": False, "message": "请求 AI 服务失败：" + str(e)}
        obj = _ai_extract_json(content)
        if not obj or not isinstance(obj.get("pattern"), str) or not obj["pattern"].strip():
            return {"ok": False, "message": "AI 没有返回有效的 pattern，回复：" + (content or "")[:200]}
        pattern = obj["pattern"]
        replace = obj.get("replace") if isinstance(obj.get("replace"), str) else ""
        try:
            re.compile(pattern)
        except re.error as e:
            last_err = str(e)
            messages.append({"role": "assistant", "content": content})
            messages.append({"role": "user", "content": "你给的正则无法编译：" + last_err + "。请按要求的 JSON 格式重新输出。"})
            continue
        return {"ok": True, "pattern": pattern, "replace": replace}
    return {"ok": False, "message": "AI 给出的正则两次都无法编译：" + last_err}


# ============================================================
# AI 影视识别：AI 提取片名 → TMDB 查 ID → 生成刮削规范保存路径
# ============================================================
TMDB_SYSTEM_PROMPT = (
    "你是影视资源整理助手。用户会给出网盘分享的标题（可能混乱，含站名、"
    "画质、编码等杂质）和部分文件名，请提取真实的影视信息。"
    "name=影视真实名称（优先中文译名，找不到用原名）；"
    "year=上映/首播年份（四位数字，不确定给空字符串）；"
    "type=movie（电影）或 tv（剧集）；season=季号（电影给 1，剧集不确定也给 1）；"
    "group=任务分组名，从 电影/剧集/动漫/综艺/纪录片 里选最合适的。"
    "只输出一个 JSON 对象，不要任何解释：\n"
    '{"name": "影视名", "year": "2019", "type": "movie或tv", "season": 1, "group": "电影"}'
)


TMDB_RECHECK_PROMPT = (
    "你是影视核对助手。用户会给出网盘分享的标题、部分文件名，以及若干 TMDB 候选的准确数据"
    "（正式名称、tmdb id、年份；剧集还有每季的集数与首播日期），可能还附有分组生成规则。"
    "请完成三项核对（一切以 TMDB 数据为准，不要用文件名里猜的数据）："
    "1）季核对（仅剧集）：文件名里写的季/集号未必可靠——动画常见绝对集数编号"
    "（文件名写第26集，实际可能是第1季第26集，也可能是第2季第1集），季号也可能被合集/"
    "特别篇干扰。请对照文件名里的集号范围与各季集数，判断这些文件实际属于哪部候选剧的"
    "第几季；没有文件名或无法可靠判断时 tmdb_id 给 0。"
    "2）改名正则与集数偏移（有文件名时）：为该分享的视频/字幕文件一并生成改名正则，填进 regex。"
    "pattern=Python 正则（re.search 语义、raw 字符串），须匹配这些视频/字幕文件名"
    "（建议以扩展名锚定结尾，如 .*\\.(mp4|mkv|ts|ass|srt)$）；replace=变量式替换模板（禁止 \\1 "
    "反向引用），可用变量：{TASKNAME}=影视名、{SXX}=季号（两位补零）、{E}=集数、{EXT}=扩展名。"
    "剧集的 replace 必须同时含 {SXX} 和 {E}（如 {TASKNAME}.{SXX}E{E}.{EXT}），电影不含 {E}"
    "（如 {TASKNAME}.{EXT}）。改名引擎会从【原文件名】按固定优先级提取 {E} 的值：S01E05 式 E "
    "后数字 → E05 → EP05 → 第X集/期/话/部/篇 → 数字紧跟集/期/话/部/篇 → 其他独立数字。"
    "ep_offset 必须依据你写的 replace 来算：按上述优先级从文件名提取出数字 X，则真实集号="
    "X+ep_offset（合季：文件名写第1集、实为第1季第13集 → ep_offset=12）；replace 不含 {E} 时 "
    "ep_offset 恒为 0；无差值或判断不了给 0。若附有改名意图（必须遵守），"
    "pattern/replace 必须在满足该意图的前提下生成（意图优先于上述剧集/电影的默认 replace 规则）。"
    "3）分组判定：若附有分组生成规则，按规则依据每个候选的 TMDB 准确数据（如本季首播"
    "日期、年份）为每个候选分别给出分组名，填进 groups（键为该候选的 tmdb id 字符串）；"
    "无规则时 groups 给空对象。只输出一个 JSON 对象，不要任何解释：\n"
    '{"tmdb_id": 123, "season": 2, "ep_offset": 12, '
    '"regex": {"pattern": "Python正则", "replace": "变量模板"}, '
    '"reason": "判定依据，一句话", "groups": {"123": "分组名"}}'
)

TMDB_DEFAULT_PATH = "/{类型}/{片名} ({年份}) [tmdbid-{tmdb}]/{季}"


def tmdb_savepath(tpl, name, year, mtype, tmdb_id, season=1, group=""):
    """按模板生成保存路径：占位符替换后清理空段，归一为 /a/b/ 形式

    占位符：{类型}=电影|剧集 {片名} {年份} {分组}=任务分组 {tmdb}=TMDB ID 裸数字
    {季}=Season nn（两位补零；电影为空段自动清理）
    """
    if mtype == "tv":
        type_cn, season_seg = "剧集", "Season %02d" % season
    else:
        type_cn, season_seg = "电影", ""
    path = (tpl or TMDB_DEFAULT_PATH) \
        .replace("{类型}", type_cn) \
        .replace("{片名}", name or "未知影视") \
        .replace("{年份}", year or "未知年份") \
        .replace("{tmdb}", "%s" % tmdb_id) \
        .replace("{分组}", (group or "").strip()) \
        .replace("{季}", season_seg)
    segs = [s.strip() for s in path.split("/") if s.strip()]
    return "/" + "/".join(segs) + "/"


def _tmdb_is_bearer(key):
    """v4 Read Access Token（JWT，eyJ 开头）走 Bearer 鉴权；v3 API Key 走 api_key 参数"""
    return (key or "").strip().startswith("eyJ")


def _tmdb_get(url):
    """GET 一个 TMDB 接口并解析 JSON；异常抛给调用方（配置了 TMDB_PROXY 时走代理；
    TMDB_KEY 是 v4 token 时自动改走 Authorization: Bearer 头）"""
    headers = {"accept": "application/json"}
    if _tmdb_is_bearer(TMDB_KEY):
        headers["Authorization"] = "Bearer " + TMDB_KEY.strip()
    req = urllib.request.Request(url, headers=headers)
    if TMDB_PROXY:
        opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({"http": TMDB_PROXY, "https": TMDB_PROXY}))
        with opener.open(req, timeout=TMDB_TIMEOUT) as r:
            return json.loads(r.read().decode("utf-8"))
    with urllib.request.urlopen(req, timeout=TMDB_TIMEOUT) as r:
        return json.loads(r.read().decode("utf-8"))


def _tmdb_seasons(base, key, tv_id):
    """拉剧集详情里的季结构：[{season_number, episode_count, air_date}]；季号 0 是特别篇，剔除"""
    q = {"language": "zh-CN"}
    if not _tmdb_is_bearer(key):
        q["api_key"] = key
    resp = _tmdb_get("%s/3/tv/%s?%s" % (base, tv_id, urllib.parse.urlencode(q)))
    seasons = []
    for s in (resp.get("seasons") or []):
        if not isinstance(s, dict):
            continue
        sn = s.get("season_number")
        if sn is None or sn == 0:
            continue
        seasons.append({"season_number": sn,
                        "episode_count": s.get("episode_count"),
                        "air_date": str(s.get("air_date") or "")})
    return seasons


def ai_tmdb(cfg, taskname, names, intent=None):
    """AI 从乱标题提取片名/年份/类型 → TMDB 搜索 → 返回候选列表与规范保存路径建议"""
    if not (cfg.get("tmdb_key") or "").strip():
        return {"ok": False, "message": "TMDB API Key 尚未配置：请到「AI 助手」卡片填写（themoviedb.org 免费注册）"}
    if not (cfg.get("ai_key") or "").strip():
        return {"ok": False, "message": "AI API Key 尚未配置：请到「AI 助手」卡片填写"}
    if not (cfg.get("ai_url") or "").strip():
        return {"ok": False, "message": "AI API 端点未配置：请到「AI 助手」卡片填写"}
    title = (taskname or "").strip()
    shown = [str(n) for n in (names or []) if str(n).strip()][:AI_MAX_NAMES]
    if not title and not shown:
        return {"ok": False, "message": "没有标题或文件名可提供给 AI"}

    user_msg = "分享标题：" + (title or "（空，请从文件名判断）")
    if shown:
        user_msg += "\n分享文件名：\n" + "\n".join("- " + n for n in shown)
    sys_prompt = (cfg.get("tmdb_prompt") or "").strip() or TMDB_SYSTEM_PROMPT
    # 分组规则不注入第一轮：分组改由第二轮依据 TMDB 准确数据判定
    group_rule = (cfg.get("tmdb_group_rule") or "").strip()
    try:
        content = _ai_chat(cfg, [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": user_msg},
        ])
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            pass
        return {"ok": False, "message": "AI 服务返回 HTTP %d：%s" % (e.code, detail or e.reason)}
    except Exception as e:
        return {"ok": False, "message": "请求 AI 服务失败：" + str(e)}
    obj = _ai_extract_json(content)
    name = str((obj or {}).get("name") or "").strip()
    if not name:
        return {"ok": False, "message": "AI 没有提取出影视名，回复：" + (content or "")[:200]}
    year = str((obj or {}).get("year") or "").strip()
    mtype = str((obj or {}).get("type") or "").strip().lower()
    if mtype not in ("movie", "tv"):
        mtype = "movie"
    try:
        season = int((obj or {}).get("season") or 1)
    except (TypeError, ValueError):
        season = 1
    if season < 1:
        season = 1
    group = str((obj or {}).get("group") or "").strip()
    if group_rule:
        group = ""  # 规则模式下弃用第一轮分组，统一由第二轮按 TMDB 数据判定

    # 识别过程记录（随结果返回，页面弹窗逐步展示，方便核对每一步依据）
    steps = ["AI 提取片名：《%s》%s%s%s" % (
        name, "剧集" if mtype == "tv" else "电影",
        (" 第%d季" % season) if mtype == "tv" else "",
        "（%s）" % year if year else "",
    )]

    global TMDB_PROXY, TMDB_KEY
    TMDB_PROXY = (cfg.get("tmdb_proxy") or "").strip()
    TMDB_KEY = (cfg.get("tmdb_key") or "").strip()
    base = (cfg.get("tmdb_url") or "").strip().rstrip("/") or "https://api.themoviedb.org"
    endpoint = "movie" if mtype == "movie" else "tv"
    params = {
        "query": name,
        "language": "zh-CN",
    }
    if not _tmdb_is_bearer(TMDB_KEY):
        params["api_key"] = TMDB_KEY
    if year:
        params["year" if endpoint == "movie" else "first_air_date_year"] = year
    url = base + "/3/search/" + endpoint + "?" + urllib.parse.urlencode(params)
    try:
        resp = _tmdb_get(url)
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            pass
        return {"ok": False, "message": "TMDB 返回 HTTP %d：%s" % (e.code, detail or "请检查 tmdb_key 是否正确（v3 API Key 与 v4 Read Access Token 均可）")}
    except Exception as e:
        return {"ok": False, "message": "请求 TMDB 失败：" + str(e) + "（国内直连不稳，可配置 TMDB 代理，或把 tmdb_url 换成可用镜像）"}
    tpl = (cfg.get("tmdb_path") or "").strip() or TMDB_DEFAULT_PATH
    results = []
    for r in (resp.get("results") or [])[:5]:
        if not isinstance(r, dict) or not r.get("id"):
            continue
        date = str(r.get("release_date") or r.get("first_air_date") or "")
        c_name = str(r.get("title") or r.get("name") or r.get("original_title") or r.get("original_name") or "").strip()
        item = {
            "tmdb_id": r.get("id"),
            "name": c_name or name,
            "year": date[:4],
            "type": endpoint,
            "group": group,
        }
        if endpoint == "movie":
            if date[:4]:
                item["taskname"] = "%s (%s)" % (item["name"], date[:4])
            else:
                item["taskname"] = item["name"]
        results.append(item)

    steps.append("TMDB 搜索「%s」%s：找到 %d 个候选" % (
        name, ("（%s 年）" % year) if year else "", len(results)))

    # 第二轮 AI：此时 TMDB 准确数据已在手（正式名称/ID/季结构/首播日期），
    # 一次调用同时完成季核对（剧集）、生成改名正则与按规则判定分组（一切以 TMDB 数据为准）
    season_check = None
    regex_res = None
    # 意图来源：请求显式携带优先（空串=明确不用意图）；未携带时回退配置记住的 ai_last_intent
    if intent is None:
        intent = (cfg.get("ai_last_intent") or "").strip()
    else:
        intent = str(intent).strip()
    if shown or group_rule:
        if endpoint == "tv":
            # 拉各候选的 TMDB 季结构（普通 HTTP 请求，非 AI）
            for item in results:
                try:
                    item["seasons"] = _tmdb_seasons(base, (cfg.get("tmdb_key") or "").strip(), item["tmdb_id"])
                except Exception:
                    item["seasons"] = []
            steps.append("拉取 %d 个候选的 TMDB 季结构（含各季首播日期）" % len(results))
        try:
            cand_lines = []
            for item in results:
                line = "- tmdb-%s %s（%s）" % (item["tmdb_id"], item["name"], item["year"] or "未知年份")
                if endpoint == "tv":
                    line += "：" + ("；".join("第%d季/%s集/首播%s" % (s["season_number"], s["episode_count"], s["air_date"])
                                               for s in item["seasons"]) or "无季结构")
                cand_lines.append(line)
            user_msg2 = "分享标题：" + (title or "（空）")
            if shown:
                user_msg2 += "\n分享文件名：\n" + "\n".join("- " + n for n in shown)
            user_msg2 += "\nTMDB 候选（一切以此数据为准）：\n" + "\n".join(cand_lines)
            if group_rule:
                user_msg2 += "\n分组生成规则（必须遵守）：\n" + group_rule
            if intent:
                user_msg2 += "\n改名意图（必须遵守）：\n" + intent
            o2 = _ai_extract_json(_ai_chat(cfg, [
                {"role": "system", "content": TMDB_RECHECK_PROMPT},
                {"role": "user", "content": user_msg2},
            ])) or {}
            if endpoint == "tv":
                cid = int(o2.get("tmdb_id") or 0)
                cseason = int(o2.get("season") or 0)
                if cid and cseason >= 1:
                    try:
                        coffset = int(o2.get("ep_offset") or 0)
                    except (TypeError, ValueError):
                        coffset = 0
                    season_check = {"tmdb_id": cid, "season": cseason, "ep_offset": coffset,
                                    "reason": str(o2.get("reason") or "").strip()}
            groups = o2.get("groups")
            if isinstance(groups, dict):
                for item in results:
                    g = str(groups.get(str(item["tmdb_id"])) or "").strip()
                    if g:
                        item["group"] = g
            # 识别+正则一体化：解析改名正则（AI 依据自己写的 replace 判偏移，两说不脱节）
            ro = o2.get("regex")
            if isinstance(ro, dict):
                rp = str(ro.get("pattern") or "").strip()
                rr = str(ro.get("replace") or "").strip()
                if rp and rr:
                    regex_res = {"pattern": rp, "replace": rr}
            parts = []
            if endpoint == "tv":
                if season_check:
                    p = "季核对为第%d季（%s）" % (season_check["season"], season_check["reason"])
                    if season_check.get("ep_offset"):
                        p += "；集数偏移 %+d：{E} 提取的文件名集号加该偏移=真实集号" % season_check["ep_offset"]
                    parts.append(p)
                else:
                    parts.append("季未修正（沿用第一轮第%d季）" % season)
            if regex_res:
                parts.append("改名正则已生成（pattern+变量式 replace%s）"
                             % ("，已按意图" if intent else ""))
            if group_rule:
                gs = sorted({item["group"] for item in results if item.get("group")})
                parts.append("分组判定：" + ("、".join(gs) if gs else "均未给出分组"))
            if parts:
                steps.append("AI 第二轮判定：" + "；".join(parts))
            # 服务端自检：用引擎同款 {E} 提取链对每个文件名模拟改名，异常时警告并建议人工核对
            if regex_res and shown:
                sc_warns, sc_ok = [], 0
                try:
                    ep_count = 0
                    if season_check:
                        for item in results:
                            if item["tmdb_id"] == season_check["tmdb_id"]:
                                for si in item.get("seasons") or []:
                                    if si["season_number"] == season_check["season"]:
                                        ep_count = si["episode_count"] or 0
                    media_exts = (".mp4", ".mkv", ".mov", ".m4v", ".avi", ".wmv", ".flv",
                                  ".ts", ".mpeg", ".mpg", ".webm", ".rmvb", ".iso",
                                  ".ass", ".srt", ".ssa", ".vtt", ".sub")
                    for n in shown:
                        if not n.lower().endswith(media_exts):
                            continue  # 海报等非视频/字幕文件本就不该被 pattern 命中，不参与自检
                        if not re.search(regex_res["pattern"], n):
                            sc_warns.append("「%s」未被 pattern 匹配" % n)
                            continue
                        if "{E}" not in regex_res["replace"]:
                            sc_ok += 1
                            continue
                        ev = None
                        for pe in DEFAULT_MAGIC_VARIABLE["{E}"]:
                            m2 = re.search(pe, n)
                            if m2:
                                ev = int(m2.group())
                                break
                        if ev is None:
                            sc_warns.append("「%s」按引擎优先级提取不到集号" % n)
                            continue
                        offset = season_check["ep_offset"] if season_check else 0
                        real = ev + offset
                        if ep_count and not (1 <= real <= ep_count):
                            sc_warns.append("「%s」提取集号 %d 加偏移 %+d=%d，超出第%d季共%d集"
                                            % (n, ev, offset, real, season_check["season"], ep_count))
                            continue
                        sc_ok += 1
                except re.error as e:
                    sc_warns.append("pattern 无法编译：" + str(e))
                if sc_warns:
                    steps.append("正则自检警告：%s；建议人工核对保存规则" % "；".join(sc_warns))
                else:
                    steps.append("正则自检：%d 个文件名模拟改名通过" % sc_ok)
        except Exception:
            steps.append("AI 第二轮失败：季/分组沿用第一轮结果")  # 不挡主流程
    if endpoint == "tv":
        for item in results:
            matched = bool(season_check) and item["tmdb_id"] == season_check["tmdb_id"]
            s = season_check["season"] if matched else season
            seasons = item.pop("seasons", None) or []
            for si in seasons:
                # 年份以 TMDB 为准：取本季首播年份（合季时不拿全剧首播年）
                if si["season_number"] == s and si["air_date"][:4]:
                    item["year"] = si["air_date"][:4]
                    break
            if matched:
                item["checked"] = True
            # 任务名只留影视名（多季靠保存路径 Season 段区分，避免带「第n季」后缀）
            item["taskname"] = item["name"]
            item["savepath"] = tmdb_savepath(tpl, item["name"], item["year"], "tv", item["tmdb_id"], s, item["group"])
    else:
        # 电影路径在分组确定后生成（{分组} 可能取第二轮按规则判定的结果）
        for item in results:
            item["savepath"] = tmdb_savepath(tpl, item["name"], item["year"], "movie", item["tmdb_id"], group=item["group"])
    if not results:
        tip = "（%s 年）" % year if year else ""
        return {"ok": False, "message": "TMDB 没有找到「%s」%s的相关结果，请人工确认影视名" % (name, tip)}
    out = {
        "ok": True,
        "extracted": {"name": name, "year": year, "type": mtype, "season": season, "group": group},
        "results": results,
        "steps": steps,
    }
    if season_check:
        out["season_check"] = season_check
    if regex_res:
        out["regex"] = regex_res
    if intent:
        out["intent"] = intent
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "QASRelay/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    # ---------- 基础输出 ----------
    def _send_bytes(self, code, body, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, code, obj):
        self._send_bytes(
            code,
            json.dumps(obj, ensure_ascii=False).encode("utf-8"),
            "application/json; charset=utf-8",
        )

    def _send_text(self, code, text):
        self._send_bytes(code, text.encode("utf-8"), "text/plain; charset=utf-8")

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(length) if length else b""

    # ---------- 路由 ----------
    def _route(self, method):
        global last_seen, bye_at
        last_seen = time.time()
        u = urllib.parse.urlparse(self.path)
        path = u.path

        # 除 _bye 外任何请求都视为页面还活着（刷新页面时 pagehide 会先发 _bye）
        if path != "/_bye":
            bye_at = 0.0

        if path == "/_alive":
            return self._send_text(200, "qasrelay")
        if path == "/_ping":
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/_bye":
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            bye_at = time.time()
            return
        if path == "/_cfg":
            if method == "GET":
                return self._send_json(200, read_cfg())
            try:
                data = json.loads(self._read_body().decode("utf-8") or "{}")
                write_cfg(data)
                return self._send_json(200, {"ok": True})
            except Exception as e:
                return self._send_json(400, {"ok": False, "message": str(e)})
        if path == "/ai/prompt":
            ptype = (urllib.parse.parse_qs(u.query).get("type") or [""])[0]
            return self._send_json(200, {"prompt": TMDB_SYSTEM_PROMPT if ptype == "tmdb" else AI_SYSTEM_PROMPT})
        if path == "/_qlfiles":
            if not os.path.isdir(QL_DIR):
                return self._send_json(500, {"ok": False, "message": "找不到运行体目录：" + QL_DIR})
            return self._send_json(200, ql_local_files())
        if path == "/_qlfile":
            p = (urllib.parse.parse_qs(u.query).get("p") or [""])[0]
            full = ql_file_abs(p)
            if not full:
                return self._send_text(404, "文件不存在或路径非法：" + p)
            if os.path.splitext(full)[1].lower() in BINARY_EXTS:
                return self._send_text(415, "二进制文件不支持网页读取：" + p)
            try:
                with open(full, "r", encoding="utf-8") as f:
                    body = f.read().encode("utf-8")
            except (UnicodeDecodeError, OSError) as e:
                return self._send_text(500, "读取失败：" + str(e))
            return self._send_bytes(200, body, "text/plain; charset=utf-8")
        if path == "/quark/preview":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
            except Exception as e:
                return self._send_json(400, {"ok": False, "message": "请求体不是合法 JSON：" + str(e)})
            if not isinstance(body, dict):
                body = {}
            try:
                result = quark_preview(
                    (body.get("cookie") or "").strip(),
                    (body.get("shareurl") or "").strip(),
                    body.get("task") if isinstance(body.get("task"), dict) else {},
                    body.get("magic_regex") if isinstance(body.get("magic_regex"), dict) else {},
                    (body.get("fid") or "").strip(),
                )
            except urllib.error.HTTPError as e:
                detail = ""
                try:
                    detail = e.read().decode("utf-8", "replace")[:300]
                except Exception:
                    pass
                return self._send_json(502, {"ok": False, "message":
                    "夸克接口返回 HTTP %d：%s" % (e.code, detail or e.reason)})
            except Exception as e:
                return self._send_json(502, {"ok": False, "message": "请求夸克接口失败：" + str(e)})
            return self._send_json(200, result)
        if path == "/ai/regex":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
            except Exception as e:
                return self._send_json(400, {"ok": False, "message": "请求体不是合法 JSON：" + str(e)})
            if not isinstance(body, dict):
                body = {}
            result = ai_regex(
                read_cfg(),
                body.get("names") if isinstance(body.get("names"), list) else [],
                (body.get("intent") or "").strip(),
                (body.get("taskname") or "").strip(),
            )
            return self._send_json(200, result)
        if path == "/ai/tmdb":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
            except Exception as e:
                return self._send_json(400, {"ok": False, "message": "请求体不是合法 JSON：" + str(e)})
            if not isinstance(body, dict):
                body = {}
            result = ai_tmdb(
                read_cfg(),
                (body.get("taskname") or "").strip(),
                body.get("names") if isinstance(body.get("names"), list) else [],
                body.get("intent") if isinstance(body.get("intent"), str) else None,
            )
            return self._send_json(200, result)
        if path in ("/", "/index.html"):
            try:
                with open(PAGE, "rb") as f:
                    body = f.read()
            except OSError as e:
                return self._send_text(500, "读不到 qas_config_builder.html：" + str(e))
            return self._send_bytes(200, body, "text/html; charset=utf-8")
        if path.startswith("/ql/"):
            return self._proxy(method, u)

        return self._send_text(404, "not found")

    def _proxy(self, method, u):
        base = (self.headers.get("X-QL-Base") or "").strip().rstrip("/")
        if not base:
            return self._send_json(400, {"code": 400, "message": "缺少 X-QL-Base 请求头"})

        target = base + "/open" + u.path[len("/ql"):]
        if u.query:
            target += "?" + u.query

        headers = {"accept": "application/json"}
        ctype = self.headers.get("Content-Type")
        if ctype:
            headers["content-type"] = ctype
        auth = self.headers.get("Authorization")
        if auth:
            headers["authorization"] = auth

        data = None
        if method not in ("GET", "HEAD"):
            raw = self._read_body()
            data = raw or None

        req = urllib.request.Request(target, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=PROXY_TIMEOUT) as r:
                body = r.read()
                self._send_bytes(
                    r.status,
                    body,
                    r.headers.get("Content-Type") or "application/json; charset=utf-8",
                )
        except urllib.error.HTTPError as e:
            body = e.read()
            self._send_bytes(
                e.code,
                body,
                e.headers.get("Content-Type") or "application/json; charset=utf-8",
            )
        except Exception as e:
            self._send_json(502, {"code": 502, "message": "转发到青龙失败：" + str(e)})

    def do_GET(self):
        self._route("GET")

    def do_POST(self):
        self._route("POST")

    def do_PUT(self):
        self._route("PUT")

    def do_DELETE(self):
        self._route("DELETE")


def schedule_exit(delay):
    global closing
    if closing:
        return
    closing = True

    def _stop():
        if delay:
            time.sleep(delay)
        if httpd:
            threading.Thread(target=httpd.shutdown, daemon=True).start()

    threading.Thread(target=_stop, daemon=True).start()


def idle_watch():
    global bye_at
    while True:
        time.sleep(1)
        if closing:
            return
        now = time.time()
        # 收到 pagehide 且期间没有新请求 → 页面确实关了
        if bye_at and (now - bye_at) * 1000 > BYE_EXIT_MS:
            schedule_exit(0)
            return
        # 长时间无任何请求 → 兜底退出
        if (now - last_seen) * 1000 > IDLE_EXIT_MS:
            schedule_exit(0)
            return


class RelayServer(ThreadingHTTPServer):
    # 问题1：HTTPServer 默认 allow_reuse_address=1（SO_REUSEADDR），Windows 下
    # 它允许第二个进程 bind+listen 同一端口且不报错，导致重复双击启动脚本时
    # 双中继并存、端口扫描也探测不到占用。这里显式关闭，让端口真被占时
    # bind 抛 OSError，从而走 make_server 的"换下一个候选端口"逻辑。
    allow_reuse_address = False


def make_server():
    """从 START_PORT 起逐个尝试绑定端口；全部被占时返回 (None, None)"""
    for i in range(MAX_TRIES):
        port = START_PORT + i
        try:
            return RelayServer((HOST, port), Handler), port
        except OSError:
            continue
    return None, None


def main():
    global httpd
    if not os.path.exists(PAGE):
        print("找不到 qas_config_builder.html：" + PAGE)
        return

    httpd, port = make_server()
    if not httpd:
        print("端口 %d~%d 都被占用，启动失败" % (START_PORT, START_PORT + MAX_TRIES - 1))
        return

    url = "http://%s:%d/" % (HOST, port)
    print("配置工具已启动：" + url)
    threading.Thread(target=idle_watch, daemon=True).start()

    # 守护线程打开浏览器，避免 webbrowser.open 阻塞导致进程无法退出
    def _open():
        time.sleep(0.6)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=_open, daemon=True).start()
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
