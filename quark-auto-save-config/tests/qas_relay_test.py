# -*- coding: utf-8 -*-
"""
qas_relay.py 中继逻辑自检（离线，无需网络/青龙）

用法：在 quark-auto-save-config 目录下执行
    python tests/qas_relay_test.py

原理：把 qas_relay.quark_request 替换为假实现（按 URL 返回固定 JSON），
直接调用 quark_preview 做断言。覆盖场景：
    R1  magic_regex 定义齐全：预览展开与改名正确、无警告（回归守卫）
    R2  任务用内置预设关键字（$TV_MAGIC）而配置 magic_regex 无定义：
        必须返回警告，且命中数与引擎真实行为一致（2026-12-25 核心事故：
        青龙配置 magic_regex 为空、任务 pattern=$TV_MAGIC，引擎按普通
        正则处理 → 每次运行转存 0 个文件）
    R3  分享链接指向子目录：link_fid=链接目录而非分享根；面包屑 paths
        来自服务端 full_path；fid=0 可回到分享根
    R4  服务端不返回 full_path：回退用分享链接里的路径段构造面包屑
    R5  进入子目录（fid 参数）：列出该目录内容、面包屑含新层级、
        link_fid 不变
    R6  改名结果与保存目录已有文件重名（exists 标记、忽略扩展名模式；
        新增 exists_full 含完整文件名，页面展示用）

函数层补充（V 组）——quark_preview 用户可感知错误路径：
    链接缺 pwd_id、cookie 为空、stoken 获取失败、分享详情接口失败、
    非法正则、分页拉全

AI 正则函数层（A 组）——ai_regex / _ai_extract_json：
    缺 key/端点、空文件名/空意图的前置校验；AI 回复 JSON 提容纳错
    （markdown 围栏/数组/无 JSON/非法 JSON）；正则编译失败自动带错误
    重试一次、两次失败报错；pattern 非法/replace 非字符串；HTTP 错误
    与网络异常提示可读；文件名超 60 个截断省 token

端口绑定补充（B 组）——双中继并存问题回归：
    端口被占时 bind 失败自动换下一个候选端口；同端口重复 bind 被拒绝
    （allow_reuse_address 已关闭）；候选端口全被占时返回 None

HTTP 层补充（E/C/F/X/H/I 组）——真实本地端口起停服务器（冒烟即内含）：
    E  探活端点 /_alive、/_ping、/_bye、404、首页 /
    C  配置读写 /_cfg（临时文件，绝不触碰真实 qas_push.json；分批保存
       增量合并——青龙/AI 各卡片只存自己的字段时不互清）
    F  本地文件 /_qlfiles、/_qlfile（含路径穿越拦截、二进制、编码错误）
    X  青龙代理 /ql/*（头校验、透传、上游不可达、上游错误状态透传）
    H  POST /quark/preview 的 HTTP 状态码与错误信息
    I  POST /ai/regex 的请求体校验与正常路径（临时配置文件，不外发网络）
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import qas_relay  # noqa: E402

failed = 0


def check(name, cond, detail=""):
    global failed
    if cond:
        print("  PASS  " + name)
    else:
        failed += 1
        print("  FAIL  " + name + (("  -> " + str(detail)) if detail else ""))


L1 = "f" + "0" * 30 + "1"   # 分享内的第一层目录 fid
L2 = "f" + "0" * 30 + "2"   # 分享链接指向的子目录 fid
SHARE_URL = ("https://pan.quark.cn/s/abc123#/list/share/"
             + L1 + "-根目录/" + L2 + "-子目录")

FILES = [
    {"fid": "fa", "file_name": "第01集.mp4", "dir": False, "size": 100},
    {"fid": "fb", "file_name": "poster.jpg", "dir": False, "size": 5},
]
FULL_PATH = [{"fid": L1, "file_name": "根目录"}, {"fid": L2, "file_name": "子目录"}]
SUB_FILES = [{"fid": "fc", "file_name": "第02集.mkv", "dir": False, "size": 200}]
SUB_PATH = FULL_PATH + [{"fid": "dsub", "file_name": "4K"}]

URL_TOKEN = "share/sharepage/token"
URL_DETAIL = "share/sharepage/detail"
URL_PATHLIST = "file/info/path_list"
URL_SORT = "clouddrive/file/sort"

TVM = {"$TV_MAGIC": {"pattern": r".*\.(mp4|mkv|mov|m4v|avi|mpeg|ts)$",
                     "replace": "{TASKNAME}.{SXX}E{E}.{EXT}"}}


def install_fake(detail_map, save_dir_names=None, with_full_path=True):
    """detail_map: pdir_fid -> (文件列表, full_path)；未准备响应的 fid 会直接报错"""
    def fake_request(cookie, method, url, params=None, data=None):
        params = dict(params or {})
        if URL_TOKEN in url:
            return {"status": 200, "data": {"stoken": "tok"}}
        if URL_DETAIL in url:
            pf = params.get("pdir_fid", "")
            entry = detail_map.get(pf)
            if entry is None:
                raise AssertionError("测试没有为 pdir_fid=%s 准备响应" % pf)
            lst, fp = entry
            data_out = {"list": lst}
            if with_full_path:
                data_out["full_path"] = fp
            return {"code": 0, "metadata": {"_total": len(lst)}, "data": data_out}
        if URL_PATHLIST in url:
            return {"code": 0, "data": [{"fid": "sfid"}]}
        if URL_SORT in url:
            return {"code": 0, "data": {"list": [{"file_name": n} for n in (save_dir_names or [])]}}
        raise AssertionError("未预期的请求: " + url)
    qas_relay.quark_request = fake_request


TASK_TVM = {"taskname": "剧", "pattern": "$TV_MAGIC", "replace": "", "savepath": "/剧"}


def case_r1_defined():
    print("[R1] magic_regex 定义齐全：展开与改名正确（回归守卫）")
    install_fake({L2: (FILES, FULL_PATH)}, ["已有.mp4"])
    r = qas_relay.quark_preview("__uid=1", SHARE_URL, TASK_TVM, TVM)
    check("预览成功", r.get("ok"), r.get("message"))
    if not r.get("ok"):
        return
    check("rule.magic = True", r["rule"]["magic"] is True,
          json.dumps(r["rule"], ensure_ascii=False))
    check("展开式 = 预设 pattern", r["rule"]["expanded_pattern"] == TVM["$TV_MAGIC"]["pattern"])
    check("命中 1 个视频文件", r["matched"] == 1, str(r["matched"]))
    m = [f for f in r["list"] if f["match"]]
    check("改名结果 = 剧.S01E01.mp4", m and m[0].get("re_name") == "剧.S01E01.mp4",
          json.dumps(m, ensure_ascii=False))
    check("定义齐全时无警告", not r.get("warnings"),
          json.dumps(r.get("warnings"), ensure_ascii=False))


def case_r2_undefined_warning():
    print("[R2] 预设未随配置下发：必须警告（本次事故核心场景）")
    install_fake({L2: (FILES, FULL_PATH)})
    r = qas_relay.quark_preview("__uid=1", SHARE_URL, TASK_TVM, {})
    check("预览成功", r.get("ok"), r.get("message"))
    if not r.get("ok"):
        return
    w = r.get("warnings") or []
    check("返回缺失定义警告", any("$TV_MAGIC" in str(x) for x in w),
          json.dumps(w, ensure_ascii=False))
    check("rule.magic = False（如实反映引擎行为）", r["rule"]["magic"] is False,
          json.dumps(r["rule"], ensure_ascii=False))
    check("按普通正则处理：命中 0（与引擎实际行为一致）", r["matched"] == 0, str(r["matched"]))


def case_r3_link_subdir_paths():
    print("[R3] 链接指向子目录：link_fid / 服务端面包屑 / 回分享根")
    install_fake({"0": (FILES, []), L2: (FILES, FULL_PATH)})
    task_plain = {"taskname": "剧", "pattern": "", "replace": "", "savepath": "/"}
    r = qas_relay.quark_preview("__uid=1", SHARE_URL, task_plain, {})
    check("预览成功", r.get("ok"), r.get("message"))
    if not r.get("ok"):
        return
    check("link_fid = 链接指向的子目录（非分享根）", r.get("link_fid") == L2,
          str(r.get("link_fid")))
    check("paths 来自服务端 full_path",
          [p.get("name") for p in (r.get("paths") or [])] == ["根目录", "子目录"],
          json.dumps(r.get("paths"), ensure_ascii=False))
    check("paths 每段都带 fid（供面包屑点击导航）",
          bool(r.get("paths")) and all(p.get("fid") for p in r["paths"]))
    r0 = qas_relay.quark_preview("__uid=1", SHARE_URL, task_plain, {}, fid="0")
    check("fid=0 可列出分享根目录", r0.get("ok") and r0.get("fid") == "0",
          str(r0.get("fid")))
    check("分享根目录的 paths 为空（面包屑只剩根锚点）", r0.get("paths") == [],
          json.dumps(r0.get("paths"), ensure_ascii=False))


def case_r4_fallback_paths():
    print("[R4] 服务端无 full_path：回退用链接里的路径")
    install_fake({L2: (FILES, FULL_PATH)}, with_full_path=False)
    r = qas_relay.quark_preview("__uid=1", SHARE_URL,
                                {"taskname": "剧", "pattern": "", "replace": "", "savepath": "/"},
                                {})
    check("回退面包屑 = 链接路径（根目录/子目录）",
          [p.get("name") for p in (r.get("paths") or [])] == ["根目录", "子目录"],
          json.dumps(r.get("paths"), ensure_ascii=False))


def case_r5_enter_subdir():
    print("[R5] 进入子目录（fid 参数）")
    install_fake({"dsub": (SUB_FILES, SUB_PATH)})
    r = qas_relay.quark_preview("__uid=1", SHARE_URL,
                                {"taskname": "剧", "pattern": "", "replace": "", "savepath": "/"},
                                {}, fid="dsub")
    check("预览成功", r.get("ok"), r.get("message"))
    if not r.get("ok"):
        return
    check("列出的是子目录内容", [f["name"] for f in r["list"]] == ["第02集.mkv"])
    check("当前 fid = dsub", r.get("fid") == "dsub", str(r.get("fid")))
    check("面包屑包含新层级（根目录/子目录/4K）",
          [p.get("name") for p in (r.get("paths") or [])] == ["根目录", "子目录", "4K"],
          json.dumps(r.get("paths"), ensure_ascii=False))
    check("link_fid 仍是链接目录", r.get("link_fid") == L2, str(r.get("link_fid")))


# ============================================================
# 函数层补充用例：quark_preview 错误路径 + 重名标记
# ============================================================
TASK_PLAIN = {"taskname": "剧", "pattern": "", "replace": "", "savepath": "/"}


def case_r6_exists_flag():
    print("[R6] 改名结果与保存目录已有文件重名：exists 标记")
    install_fake({L2: (FILES, FULL_PATH)}, ["剧.S01E01.mp4"])
    r = qas_relay.quark_preview("__uid=1", SHARE_URL, TASK_TVM, TVM)
    m = [f for f in (r.get("list") or []) if f.get("match")]
    check("改名后重名：exists 给出已存在的文件名",
          r.get("ok") and m and m[0].get("exists") == "剧.S01E01.mp4",
          json.dumps(m, ensure_ascii=False))
    check("非忽略扩展名模式：exists_full 与完整文件名一致",
          m and m[0].get("exists_full") == "剧.S01E01.mp4",
          json.dumps(m, ensure_ascii=False))
    # 忽略扩展名模式：目录里已有不同扩展名的同名文件也算重名
    # （注：已存在文件本身无扩展名时 splitext 取不到主干、无法匹配，
    #   这是上游 MagicRename.is_exists 的固有行为，中继如实移植，不另立预期）
    install_fake({L2: (FILES, FULL_PATH)}, ["剧.S01E01.mkv"])
    task = dict(TASK_TVM, ignore_extension=True)
    r = qas_relay.quark_preview("__uid=1", SHARE_URL, task, TVM)
    m = [f for f in (r.get("list") or []) if f.get("match")]
    check("ignore_extension：不同扩展名的同名文件也标记重名",
          # 注：ignore_ext 模式下 exists 值是去扩展名后的主干（上游
          # MagicRename.is_exists 同样返回 splitext 后的名字，中继如实移植）
          r.get("ok") and m and m[0].get("exists") == "剧.S01E01",
          json.dumps(m, ensure_ascii=False))
    check("ignore_extension：exists_full 含完整文件名（含扩展名）",
          m and m[0].get("exists_full") == "剧.S01E01.mkv",
          json.dumps(m, ensure_ascii=False))
    # 不重名时不应有 exists 字段
    install_fake({L2: (FILES, FULL_PATH)}, ["别的.mp4"])
    r = qas_relay.quark_preview("__uid=1", SHARE_URL, TASK_TVM, TVM)
    m = [f for f in (r.get("list") or []) if f.get("match")]
    check("不重名时无 exists 字段",
          r.get("ok") and m and "exists" not in m[0],
          json.dumps(m, ensure_ascii=False))
    check("不重名时无 exists_full 字段",
          r.get("ok") and m and "exists_full" not in m[0],
          json.dumps(m, ensure_ascii=False))


def case_v_preview_errors():
    print("[V] quark_preview 错误路径（不崩、提示可读）")
    r = qas_relay.quark_preview("ck", "https://pan.quark.cn/s/", TASK_PLAIN, {})
    check("链接里提取不到 pwd_id：明确报错",
          r.get("ok") is False and "pwd_id" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))
    r = qas_relay.quark_preview("", SHARE_URL, TASK_PLAIN, {})
    check("cookie 为空：明确报错",
          r.get("ok") is False and "cookie" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))

    # 获取 stoken 失败（分享失效）
    qas_relay.quark_request = lambda *a, **k: {"status": 404, "message": "分享不存在"}
    r = qas_relay.quark_preview("ck", SHARE_URL, TASK_PLAIN, {})
    check("stoken 获取失败：透传上游 message",
          r.get("ok") is False and "分享不存在" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))
    qas_relay.quark_request = lambda *a, **k: {"status": 404}
    r = qas_relay.quark_preview("ck", SHARE_URL, TASK_PLAIN, {})
    check("stoken 失败且上游无 message：用兜底提示",
          r.get("ok") is False and "获取分享失败" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))

    # 分享详情接口失败
    def _token_then(fail_obj):
        def fake(cookie, method, url, params=None, data=None):
            if URL_TOKEN in url:
                return {"status": 200, "data": {"stoken": "tok"}}
            return fail_obj
        qas_relay.quark_request = fake

    _token_then({"code": 429, "message": "请求太频繁"})
    r = qas_relay.quark_preview("ck", SHARE_URL, TASK_PLAIN, {})
    check("分享详情失败：透传上游 message",
          r.get("ok") is False and "请求太频繁" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))
    _token_then({"code": 500})
    r = qas_relay.quark_preview("ck", SHARE_URL, TASK_PLAIN, {})
    check("分享详情失败且上游无 message：用兜底提示",
          r.get("ok") is False and "获取分享内容失败" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))

    # 非法正则（pattern / update_subdir）
    install_fake({L2: (FILES, FULL_PATH)})
    r = qas_relay.quark_preview("ck", SHARE_URL, {"pattern": "(", "replace": "x"}, {})
    check("非法 pattern：提示正则无法编译",
          r.get("ok") is False and "正则无法编译" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))
    r = qas_relay.quark_preview("ck", SHARE_URL, dict(TASK_PLAIN, update_subdir="["), {})
    check("非法 update_subdir：提示正则无法编译",
          r.get("ok") is False and "正则无法编译" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))

    # 分页拉全：_total=3，一页只给 2 条，需翻页
    pages = []

    def paged_fake(cookie, method, url, params=None, data=None):
        params = dict(params or {})
        if URL_TOKEN in url:
            return {"status": 200, "data": {"stoken": "tok"}}
        if URL_DETAIL in url:
            page = int(params.get("_page", 1))
            pages.append(page)
            lst = ([{"fid": "p1", "file_name": "1.mp4"}, {"fid": "p2", "file_name": "2.mp4"}]
                   if page == 1 else [{"fid": "p3", "file_name": "3.mp4"}])
            return {"code": 0, "metadata": {"_total": 3}, "data": {"list": lst}}
        return {"code": -1}  # path_list 等其他接口失败不影响预览

    qas_relay.quark_request = paged_fake
    r = qas_relay.quark_preview("ck", SHARE_URL, TASK_PLAIN, {})
    check("分页拉全：合并 3 个文件",
          r.get("ok") and r.get("total") == 3 and len(r.get("list") or []) == 3,
          json.dumps(r.get("list") if r.get("ok") else r, ensure_ascii=False))
    check("分页按 _page 1→2 请求", pages[:2] == [1, 2], str(pages))


# ============================================================
# 端口绑定补充用例：双中继并存问题回归（问题1）
# ============================================================
import socket                                # noqa: E402
from socketserver import TCPServer           # noqa: E402


def _free_ports(n):
    """取 n 个当前空闲端口（bind 0 后立即释放，存在极小的竞争窗口）"""
    ports = []
    for _ in range(n):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.bind(("127.0.0.1", 0))
        ports.append(s.getsockname()[1])
        s.close()
    return ports


def case_b_bind_conflict():
    print("[B] 端口被占：bind 失败换端口（双中继并存回归）")
    p1, p2, p3 = _free_ports(3)
    # 用普通 TCPServer（不开 SO_REUSEADDR）占住 p1，模拟已有进程监听
    holder = TCPServer(("127.0.0.1", p1), None)
    old_start, old_max = qas_relay.START_PORT, qas_relay.MAX_TRIES
    qas_relay.START_PORT, qas_relay.MAX_TRIES = p1, 3
    try:
        srv, port = qas_relay.make_server()
        check("首个候选端口被占 → 换绑下一个候选端口",
              srv is not None and port == p2, str((port, p1, p2)))
        if srv:
            srv.server_close()

        # 同端口第二个中继必须 bind 失败（allow_reuse_address 已关闭，
        # 不再出现 Windows 下 SO_REUSEADDR 双进程并存同端口的假象）
        dup_ok = False
        dup = None
        try:
            dup = qas_relay.RelayServer(("127.0.0.1", p1), qas_relay.Handler)
        except OSError:
            dup_ok = True
        if dup:
            dup.server_close()
        check("同端口重复 bind 被拒绝（不再双中继并存）", dup_ok)

        # 候选端口全部被占 → 返回 None（上层可提示启动失败）
        h2 = TCPServer(("127.0.0.1", p2), None)
        h3 = TCPServer(("127.0.0.1", p3), None)
        try:
            srv, port = qas_relay.make_server()
            check("候选端口全被占 → 返回 None（启动失败可提示）", srv is None,
                  str((srv, port)))
        finally:
            h2.server_close()
            h3.server_close()
    finally:
        holder.server_close()
        qas_relay.START_PORT, qas_relay.MAX_TRIES = old_start, old_max


# ============================================================
# HTTP 层补充用例：真实本地端口起停服务器（端口由系统分配，避免冲突；
# 用完即 shutdown+server_close，兼作真实服务器冒烟测试）
# ============================================================
import io                                                            # noqa: E402
import shutil                                                        # noqa: E402
import tempfile                                                      # noqa: E402
import threading                                                     # noqa: E402
import urllib.error                                                  # noqa: E402
import urllib.request                                                # noqa: E402
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402


def _req(url, method="GET", data=None, headers=None, timeout=10):
    """发 HTTP 请求，返回 (状态码, 响应体字节)；4xx/5xx 也正常返回而不抛异常"""
    h = {"Connection": "close"}
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


class _FakeQL(BaseHTTPRequestHandler):
    """假青龙上游：/open/* 回显请求信息；/open/status404 返回 404"""

    def log_message(self, fmt, *args):
        pass

    def _reply(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/open/status404"):
            self._reply(404, {"code": 404, "message": "脚本不存在"})
        else:
            self._reply(200, {"code": 200, "method": "GET", "path": self.path,
                              "auth": self.headers.get("Authorization")})

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        self._reply(200, {"code": 200, "method": "POST", "path": self.path,
                          "body": raw.decode("utf-8", "replace"),
                          "auth": self.headers.get("Authorization")})


def case_e_basic(relay_url):
    print("[E] 基础端点：/_alive、/_ping、/_bye、404、首页")
    code, body = _req(relay_url + "_alive")
    check("/_alive 返回 200 且内容为 qasrelay", code == 200 and body == b"qasrelay",
          str((code, body)))
    code, body = _req(relay_url + "_ping")
    check("/_ping 返回 204 无内容", code == 204 and body == b"", str((code, body)))
    code, body = _req(relay_url + "_bye")
    check("/_bye 返回 204", code == 204, str(code))
    code, body = _req(relay_url + "not-exist")
    check("未知路径返回 404", code == 404, str(code))
    if os.path.exists(qas_relay.PAGE):
        code, body = _req(relay_url)
        check("首页 / 返回 200 HTML", code == 200 and body.lstrip()[:1] == b"<",
              str(code))
        code, _ = _req(relay_url + "index.html")
        check("/index.html 同样返回 200", code == 200, str(code))


def case_c_cfg(tmpdir, relay_url):
    print("[C] 配置读写 /_cfg（临时文件，不触碰真实 qas_push.json）")
    old_cfg = qas_relay.CFG_FILE
    qas_relay.CFG_FILE = os.path.join(tmpdir, "qas_push.json")
    try:
        code, body = _req(relay_url + "_cfg")
        cfg = json.loads(body)
        check("无配置文件时 GET 返回 200 + 默认值",
              code == 200 and cfg.get("base") == ""
              and cfg.get("path") == "quark-auto-save-ql"
              and cfg.get("restart") is True,
              json.dumps(cfg, ensure_ascii=False))
        check("默认值含 AI 正则字段（url/model/空 key/空常用意图/空最近意图/空自定义提示词）",
              cfg.get("ai_url") and cfg.get("ai_model") == "glm-4-flash"
              and cfg.get("ai_key") == "" and cfg.get("ai_intents") == []
              and cfg.get("ai_last_intent") == "" and cfg.get("ai_prompt") == "",
              json.dumps(cfg, ensure_ascii=False))
        code, body = _req(relay_url + "_cfg", method="POST",
                          data=json.dumps({"base": "http://127.0.0.1:5700",
                                           "cid": "test-cid", "cs": "test-cs"})
                          .encode("utf-8"))
        check("POST 保存成功返回 ok:true",
              code == 200 and json.loads(body).get("ok") is True,
              str((code, body)))
        with open(qas_relay.CFG_FILE, "r", encoding="utf-8") as f:
            saved = json.load(f)
        check("配置已写入临时文件且补齐默认字段",
              saved.get("base") == "http://127.0.0.1:5700"
              and saved.get("path") == "quark-auto-save-ql",
              json.dumps(saved, ensure_ascii=False))
        code, body = _req(relay_url + "_cfg")
        cfg = json.loads(body)
        check("GET 读回刚保存的值", cfg.get("base") == "http://127.0.0.1:5700",
              json.dumps(cfg, ensure_ascii=False))

        # 增量合并：页面青龙/AI 各卡片分批只存自己的字段，不能互清
        code, body = _req(relay_url + "_cfg", method="POST",
                          data=json.dumps({"ai_key": "sk-test"}).encode("utf-8"))
        check("分批保存 AI 卡片字段 → ok:true",
              code == 200 and json.loads(body).get("ok") is True, str((code, body)))
        code, body = _req(relay_url + "_cfg", method="POST",
                          data=json.dumps({"base": "http://10.0.0.2:5700"}).encode("utf-8"))
        check("再分批保存青龙卡片字段 → ok:true", code == 200, str(code))
        code, body = _req(relay_url + "_cfg")
        cfg = json.loads(body)
        check("增量合并：分批保存的字段共存（ai_key/cid 保留 + base 更新）",
              cfg.get("ai_key") == "sk-test" and cfg.get("cid") == "test-cid"
              and cfg.get("base") == "http://10.0.0.2:5700",
              json.dumps(cfg, ensure_ascii=False))

        # 方案 C + 系统提示词可编辑：常用意图/最近意图/自定义提示词（保存读回、与其他字段共存不互清）
        code, body = _req(relay_url + "_cfg", method="POST",
                          data=json.dumps({"ai_intents": ["只要 mp4", "去前缀"],
                                           "ai_last_intent": "上次意图",
                                           "ai_prompt": "自定义提示词"}).encode("utf-8"))
        check("分批保存常用意图字段 → ok:true",
              code == 200 and json.loads(body).get("ok") is True, str((code, body)))
        code, body = _req(relay_url + "_cfg")
        cfg = json.loads(body)
        check("常用意图/最近意图/自定义提示词保存后读回（其他字段不丢）",
              cfg.get("ai_intents") == ["只要 mp4", "去前缀"]
              and cfg.get("ai_last_intent") == "上次意图"
              and cfg.get("ai_prompt") == "自定义提示词"
              and cfg.get("ai_key") == "sk-test",
              json.dumps(cfg, ensure_ascii=False))
        code, body = _req(relay_url + "_cfg", method="POST", data=b"{not-json")
        check("POST 非法 JSON → 400 + message",
              code == 400 and json.loads(body).get("ok") is False
              and json.loads(body).get("message"),
              str((code, body)))
        with open(qas_relay.CFG_FILE, "w", encoding="utf-8") as f:
            f.write("{broken")
        code, body = _req(relay_url + "_cfg")
        check("配置文件损坏时 GET 回退默认值不崩",
              code == 200 and json.loads(body).get("base") == "", str(code))
    finally:
        qas_relay.CFG_FILE = old_cfg


def case_f_local_files(tmpdir, relay_url):
    print("[F] 本地文件端点：/_qlfiles、/_qlfile")
    old_dir = qas_relay.QL_DIR
    ql = os.path.join(tmpdir, "qlrun")
    os.makedirs(os.path.join(ql, "sub"))
    os.makedirs(os.path.join(ql, "__pycache__"))
    with open(os.path.join(ql, "a.py"), "w", encoding="utf-8") as f:
        f.write("print(1)\n")
    with open(os.path.join(ql, "sub", "c.txt"), "w", encoding="utf-8") as f:
        f.write("hello")
    with open(os.path.join(ql, "b.pyc"), "wb") as f:
        f.write(b"\x00\x01")          # 二进制后缀：列出但标记、网页不可读
    with open(os.path.join(ql, "sub", "bad.dat"), "wb") as f:
        f.write(b"\xff\xfe\x00")      # 非 UTF-8 文本：读取应报 500
    with open(os.path.join(ql, "__pycache__", "x.py"), "w", encoding="utf-8") as f:
        f.write("skip")
    qas_relay.QL_DIR = ql
    try:
        code, body = _req(relay_url + "_qlfiles")
        files = json.loads(body)
        ps = set(f.get("p") for f in files)
        check("GET /_qlfiles 返回 200 文件列表",
              code == 200 and ps == {"a.py", "b.pyc", "sub/c.txt", "sub/bad.dat"},
              str(sorted(ps)))
        a = next(f for f in files if f["p"] == "a.py")
        check("文本文件带 sha256（64 位）", len(a.get("sha256", "")) == 64, str(a))
        b = next(f for f in files if f["p"] == "b.pyc")
        check("二进制后缀标记 binary 且跳过 sha256",
              b.get("binary") is True and not b.get("sha256"), str(b))
        code, body = _req(relay_url + "_qlfile?p=a.py")
        check("读取文本文件 200", code == 200 and body == b"print(1)\n", str((code, body)))
        code, body = _req(relay_url + "_qlfile?p=sub%2Fc.txt")
        check("子目录文件可读", code == 200 and body == b"hello", str(code))
        code, body = _req(relay_url + "_qlfile?p=nope.py")
        check("不存在的文件返回 404", code == 404, str((code, body)))
        code, body = _req(relay_url + "_qlfile?p=..%2Fa.py")
        check("路径穿越（../）被拦截返回 404", code == 404, str((code, body)))
        code, body = _req(relay_url + "_qlfile?p=..%5C..%5Cqas_push.json")
        check("反斜杠路径穿越同样被拦截", code == 404, str((code, body)))
        code, body = _req(relay_url + "_qlfile?p=b.pyc")
        check("二进制文件网页读取返回 415", code == 415, str((code, body)))
        code, body = _req(relay_url + "_qlfile?p=sub%2Fbad.dat")
        check("非 UTF-8 文件读取失败返回 500 且带提示",
              code == 500 and "读取失败" in body.decode("utf-8", "replace"),
              str((code, body)))
        qas_relay.QL_DIR = os.path.join(tmpdir, "qlrun_missing")
        code, body = _req(relay_url + "_qlfiles")
        o = json.loads(body)
        check("运行体目录缺失 → 500 + 明确提示",
              code == 500 and o.get("ok") is False and "运行体" in o.get("message", ""),
              str((code, body)))
    finally:
        qas_relay.QL_DIR = old_dir


def case_x_proxy(relay_url, ql_url):
    print("[X] 青龙代理 /ql/*")
    code, body = _req(relay_url + "ql/auth/token", headers={"X-QL-Base": ql_url})
    o = json.loads(body)
    check("GET 转发到 {base}/open/*", code == 200 and o.get("path") == "/open/auth/token",
          str((code, o)))
    code, body = _req(relay_url + "ql/scripts/detail?id=5", headers={"X-QL-Base": ql_url})
    o = json.loads(body)
    check("查询串透传", code == 200 and o.get("path") == "/open/scripts/detail?id=5", str(o))
    code, body = _req(relay_url + "ql/crons", method="POST",
                      data=b'{"name":"job"}',
                      headers={"X-QL-Base": ql_url, "Content-Type": "application/json",
                               "Authorization": "Bearer tok123"})
    o = json.loads(body)
    check("POST 转发并透传请求体", code == 200 and o.get("body") == '{"name":"job"}', str(o))
    check("Authorization 凭据头透传", o.get("auth") == "Bearer tok123", str(o))
    code, body = _req(relay_url + "ql/auth/token")
    o = json.loads(body)
    check("缺 X-QL-Base → 400 + 明确提示",
          code == 400 and "X-QL-Base" in o.get("message", ""), str((code, o)))
    code, body = _req(relay_url + "ql/scripts/download")
    o = json.loads(body)
    check("缺 X-QL-Base 的 POST 同样 400", code == 400, str(code))
    code, body = _req(relay_url + "ql/status404", headers={"X-QL-Base": ql_url})
    o = json.loads(body)
    check("上游 404 状态码与响应体透传",
          code == 404 and o.get("code") == 404 and o.get("message") == "脚本不存在",
          str((code, o)))
    code, body = _req(relay_url + "ql/auth/token", headers={"X-QL-Base": "http://127.0.0.1:1"})
    o = json.loads(body)
    check("上游不可达 → 502 + 明确提示",
          code == 502 and o.get("code") == 502 and "青龙" in o.get("message", ""),
          str((code, o)))


def case_h_preview_http(relay_url):
    print("[H] POST /quark/preview HTTP 层")
    code, body = _req(relay_url + "quark/preview", method="POST", data=b"{bad json")
    o = json.loads(body)
    check("请求体非法 JSON → 400 + ok:false + 提示",
          code == 400 and o.get("ok") is False and o.get("message"), str((code, o)))
    code, body = _req(relay_url + "quark/preview", method="POST", data=b'["not","dict"]')
    o = json.loads(body)
    check("请求体是数组：按空参处理 → 200 + 业务错误提示",
          code == 200 and o.get("ok") is False and o.get("message"), str((code, o)))

    qas_relay.quark_request = lambda *a, **k: (_ for _ in ()).throw(
        RuntimeError("connection timed out"))
    code, body = _req(relay_url + "quark/preview", method="POST",
                      data=json.dumps({"cookie": "ck", "shareurl": SHARE_URL})
                      .encode("utf-8"))
    o = json.loads(body)
    check("夸克接口抛异常 → 502 + 请求夸克接口失败",
          code == 502 and o.get("ok") is False
          and "请求夸克接口失败" in o.get("message", ""), str((code, o)))

    def _http_err(*a, **k):
        raise urllib.error.HTTPError("https://x", 403, "Forbidden", {},
                                     io.BytesIO(b'{"code":403,"message":"need login"}'))
    qas_relay.quark_request = _http_err
    code, body = _req(relay_url + "quark/preview", method="POST",
                      data=json.dumps({"cookie": "ck", "shareurl": SHARE_URL})
                      .encode("utf-8"))
    o = json.loads(body)
    check("夸克接口返回 HTTP 错误 → 502 且带状态码与响应摘要",
          code == 502 and "HTTP 403" in o.get("message", "")
          and "need login" in o.get("message", ""), o.get("message"))

    install_fake({L2: (FILES, FULL_PATH)})
    code, body = _req(relay_url + "quark/preview", method="POST",
                      data=json.dumps({"cookie": "ck", "shareurl": SHARE_URL,
                                       "task": {"taskname": "剧", "pattern": "",
                                                "replace": ""},
                                       "magic_regex": {}}).encode("utf-8"))
    o = json.loads(body)
    check("正常路径 → 200 + ok:true + 文件列表",
          code == 200 and o.get("ok") is True and o.get("total") == 2, str((code, o)))


# ============================================================
# AI 正则补充用例（A 组函数层 + I 组 HTTP 层）
# ============================================================
AI_CFG = {"ai_url": "https://ai.example/v4/chat/completions", "ai_key": "sk-test",
          "ai_model": "glm-4-flash"}


def case_a_ai_regex():
    print("[A] ai_regex 函数层：前置校验 / JSON 提容 / 编译重试 / 提示可读")
    r = qas_relay.ai_regex({}, ["a.mp4"], "意图")
    check("缺 key：明确提示去进阶设置配置",
          r.get("ok") is False and "尚未配置" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))
    r = qas_relay.ai_regex({"ai_key": "sk-test"}, ["a.mp4"], "意图")
    check("缺端点：明确提示", r.get("ok") is False and "端点未配置" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))
    r = qas_relay.ai_regex(AI_CFG, [], "意图")
    check("没有文件名：明确报错", r.get("ok") is False and "没有文件名" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))
    r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "   ")
    check("空意图：明确报错", r.get("ok") is False and "一句话" in r.get("message", ""),
          json.dumps(r, ensure_ascii=False))

    # _ai_extract_json：裸 JSON / markdown 围栏 / 数组 / 无 JSON / 非法 JSON
    check("提取：裸 JSON 对象",
          qas_relay._ai_extract_json('{"pattern":"a"}') == {"pattern": "a"})
    check("提取：markdown 围栏与前后废话",
          qas_relay._ai_extract_json('好的```json\n{"pattern":"a"}\n```以上') == {"pattern": "a"})
    check("提取：数组 → None", qas_relay._ai_extract_json("[1,2]") is None)
    check("提取：无 JSON → None", qas_relay._ai_extract_json("抱歉我不明白") is None)
    check("提取：非法 JSON → None", qas_relay._ai_extract_json('{"pattern": }') is None)

    # 正常生成：捕获提示词验证 任务名 / 意图 trim / 超 60 个截断
    capture = {}

    def good_chat(cfg, messages):
        capture["messages"] = messages
        # 源码 4 个反斜杠 = 字符串里 2 个 = JSON 解析后 1 个（\.mp4$）
        return '{"pattern": "\\\\.mp4$", "replace": "{E}.{EXT}"}'

    old_chat = qas_relay._ai_chat
    qas_relay._ai_chat = good_chat
    try:
        names = ["f%03d.mp4" % i for i in range(61)]
        r = qas_relay.ai_regex(AI_CFG, names, "  只要 mp4 视频文件  ", taskname="测试剧")
        check("正常生成：ok:true 且 pattern/replace 原样返回",
              r.get("ok") is True and r.get("pattern") == "\\.mp4$"
              and r.get("replace") == "{E}.{EXT}",
              json.dumps(r, ensure_ascii=False))
        user_msg = (capture["messages"] or [{}])[-1].get("content", "")
        check("提示词含任务名与 trim 后的意图",
              "任务名：测试剧" in user_msg
              and "用户意图：只要 mp4 视频文件" in user_msg, user_msg)
        check("超 60 个文件名截断：f059 在、f060 不在、带截断说明",
              "f059.mp4" in user_msg and "f060.mp4" not in user_msg
              and "仅列出前 60" in user_msg, user_msg)
        check("system 提示词说明 Python re 规则",
              "Python re" in capture["messages"][0].get("content", ""))
        qas_relay.ai_regex(dict(AI_CFG, ai_prompt="自定义提示词XYZ"), ["a.mp4"], "只要 mp4")
        check("自定义系统提示词生效：非空覆盖内置",
              capture["messages"][0].get("content") == "自定义提示词XYZ",
              str(capture["messages"][0]))
        qas_relay.ai_regex(dict(AI_CFG, ai_prompt="   "), ["a.mp4"], "只要 mp4")
        check("空白自定义提示词：回退内置",
              "Python re" in capture["messages"][0].get("content", ""))

        # 编译失败 → 带错误自动重试一次，第二次成功
        seq = []

        def flaky_chat(cfg, messages):
            seq.append(list(messages))
            if len(seq) == 1:
                return '{"pattern": "([unclosed", "replace": ""}'
            return '{"pattern": "\\\\.mp4$", "replace": ""}'

        qas_relay._ai_chat = flaky_chat
        r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "只要 mp4")
        check("编译失败自动重试一次后成功",
              r.get("ok") is True and r.get("pattern") == "\\.mp4$" and len(seq) == 2,
              json.dumps(r, ensure_ascii=False))
        check("重试时把编译错误与 AI 回复带回对话",
              seq[1][-1].get("content", "").startswith("你给的正则无法编译")
              and seq[1][-2].get("role") == "assistant", str(seq[1][-2:]))

        def bad_chat(cfg, messages):
            seq.append(1)
            return '{"pattern": "([unclosed", "replace": ""}'

        seq[:] = []
        qas_relay._ai_chat = bad_chat
        r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "只要 mp4")
        check("两次都无法编译：报错且只调用两次",
              r.get("ok") is False and "两次都无法编译" in r.get("message", "")
              and len(seq) == 2, json.dumps(r, ensure_ascii=False))

        qas_relay._ai_chat = lambda cfg, messages: "抱歉，我无法理解"
        r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "只要 mp4")
        check("回复里没有 JSON：给出回复摘要",
              r.get("ok") is False and "没有返回有效的 pattern" in r.get("message", "")
              and "抱歉" in r.get("message", ""), json.dumps(r, ensure_ascii=False))

        qas_relay._ai_chat = lambda cfg, messages: '{"pattern": 123, "replace": ""}'
        r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "只要 mp4")
        check("pattern 非字符串：报错",
              r.get("ok") is False and "没有返回有效的 pattern" in r.get("message", ""),
              json.dumps(r, ensure_ascii=False))
        qas_relay._ai_chat = lambda cfg, messages: '{"pattern": "   ", "replace": ""}'
        r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "只要 mp4")
        check("pattern 为空白串：报错",
              r.get("ok") is False and "没有返回有效的 pattern" in r.get("message", ""),
              json.dumps(r, ensure_ascii=False))
        qas_relay._ai_chat = lambda cfg, messages: '{"pattern": "\\\\.mp4$", "replace": 123}'
        r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "只要 mp4")
        check("replace 非字符串：置空不报错",
              r.get("ok") is True and r.get("replace") == "",
              json.dumps(r, ensure_ascii=False))

        # _ai_chat URL 归一化：缺 /chat/completions 自动补全（打桩 urlopen，不外发网络）
        old_open = qas_relay.urllib.request.urlopen
        seen = {}

        def fake_open(req, timeout=None):
            seen["url"] = req.full_url
            return io.BytesIO('{"choices":[{"message":{"content":"ok"}}]}'.encode("utf-8"))

        qas_relay.urllib.request.urlopen = fake_open
        real_chat = old_chat  # 前面的用例把 _ai_chat 换成了桩，这里恢复真实函数走 urlopen
        qas_relay._ai_chat = real_chat
        try:
            for raw, want in [
                ("https://x.cn/v1", "https://x.cn/v1/chat/completions"),
                ("https://x.cn/v1/", "https://x.cn/v1/chat/completions"),
                ("https://x.cn/api/paas/v4/chat/completions",
                 "https://x.cn/api/paas/v4/chat/completions"),
                ("https://x.cn/v4/chat/completions/",
                 "https://x.cn/v4/chat/completions"),
            ]:
                qas_relay._ai_chat({"ai_url": raw, "ai_key": "k", "ai_model": "m"}, [])
                check("URL 归一化：%s" % raw, seen.get("url") == want, seen.get("url"))
        finally:
            qas_relay.urllib.request.urlopen = old_open

        def http_err_chat(cfg, messages):
            raise urllib.error.HTTPError(
                "https://ai.example", 401, "Unauthorized", {},
                io.BytesIO('{"error":{"message":"invalid api key"}}'.encode("utf-8")))

        qas_relay._ai_chat = http_err_chat
        r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "只要 mp4")
        check("AI 服务 HTTP 错误：状态码与响应摘要",
              r.get("ok") is False and "HTTP 401" in r.get("message", "")
              and "invalid api key" in r.get("message", ""),
              json.dumps(r, ensure_ascii=False))

        def boom_chat(cfg, messages):
            raise RuntimeError("connection refused")

        qas_relay._ai_chat = boom_chat
        r = qas_relay.ai_regex(AI_CFG, ["a.mp4"], "只要 mp4")
        check("网络异常：提示可读不裸抛",
              r.get("ok") is False and "请求 AI 服务失败" in r.get("message", "")
              and "connection refused" in r.get("message", ""),
              json.dumps(r, ensure_ascii=False))
    finally:
        qas_relay._ai_chat = old_chat


def case_i_ai_http(tmpdir, relay_url):
    print("[I] POST /ai/regex HTTP 层（临时配置文件，不触碰真实 qas_push.json）")
    old_cfg = qas_relay.CFG_FILE
    qas_relay.CFG_FILE = os.path.join(tmpdir, "ai_push.json")
    old_chat = qas_relay._ai_chat
    try:
        code, body = _req(relay_url + "ai/regex", method="POST", data=b"{bad json")
        o = json.loads(body)
        check("请求体非法 JSON → 400 + ok:false + 提示",
              code == 400 and o.get("ok") is False and o.get("message"), str((code, o)))
        code, body = _req(relay_url + "ai/regex", method="POST", data=b'["not","dict"]')
        o = json.loads(body)
        check("数组请求体按空参处理 → 200 + 未配置 key 提示",
              code == 200 and o.get("ok") is False and "尚未配置" in o.get("message", ""),
              str((code, o)))

        # 写入 AI 配置后走通全链路（_ai_chat 打桩，不外发网络）
        with open(qas_relay.CFG_FILE, "w", encoding="utf-8") as f:
            json.dump({"ai_url": "https://ai.example/v4/chat/completions",
                       "ai_key": "sk-test", "ai_model": "glm-4-flash"}, f)

        def fake_chat(cfg, messages):
            return '{"pattern": "\\\\.mp4$", "replace": "{E}.{EXT}"}'

        qas_relay._ai_chat = fake_chat
        code, body = _req(relay_url + "ai/regex", method="POST",
                          data=json.dumps({"names": ["第01集.mp4", "海报.jpg"],
                                           "intent": "只要 mp4", "taskname": "剧"})
                          .encode("utf-8"))
        o = json.loads(body)
        check("正常路径 → 200 + ok:true + pattern/replace",
              code == 200 and o.get("ok") is True and o.get("pattern") == "\\.mp4$"
              and o.get("replace") == "{E}.{EXT}", str((code, o)))

        code, body = _req(relay_url + "ai/prompt")
        o = json.loads(body)
        check("GET /ai/prompt → 200 + 内置默认提示词原文",
              code == 200 and o.get("prompt") == qas_relay.AI_SYSTEM_PROMPT
              and "Python re" in o.get("prompt", ""), str((code, o)))
    finally:
        qas_relay.CFG_FILE = old_cfg
        qas_relay._ai_chat = old_chat


def _run_http_cases():
    """起两个本地服务器（中继 + 假青龙）跑 HTTP 层用例；finally 里彻底清理"""
    relay = None
    upstream = None
    tmpdir = tempfile.mkdtemp(prefix="qas_relay_test_")
    old_request = qas_relay.quark_request
    try:
        relay = ThreadingHTTPServer(("127.0.0.1", 0), qas_relay.Handler)
        threading.Thread(target=relay.serve_forever, daemon=True).start()
        relay_url = "http://127.0.0.1:%d/" % relay.server_address[1]
        upstream = ThreadingHTTPServer(("127.0.0.1", 0), _FakeQL)
        threading.Thread(target=upstream.serve_forever, daemon=True).start()
        ql_url = "http://127.0.0.1:%d" % upstream.server_address[1]

        case_e_basic(relay_url)
        print("")
        case_c_cfg(tmpdir, relay_url)
        print("")
        case_f_local_files(tmpdir, relay_url)
        print("")
        case_x_proxy(relay_url, ql_url)
        print("")
        case_h_preview_http(relay_url)
        print("")
        case_i_ai_http(tmpdir, relay_url)
        print("")
    finally:
        qas_relay.quark_request = old_request
        for srv in (relay, upstream):
            if srv:
                srv.shutdown()
                srv.server_close()
        shutil.rmtree(tmpdir, ignore_errors=True)


for case in [case_r1_defined, case_r2_undefined_warning, case_r3_link_subdir_paths,
             case_r4_fallback_paths, case_r5_enter_subdir, case_r6_exists_flag,
             case_v_preview_errors, case_b_bind_conflict, case_a_ai_regex]:
    case()
    print("")

# HTTP 层用例（含真实服务器冒烟：临时端口起停，测完彻底清理）
_run_http_cases()

if failed:
    print("结果：%d 项 FAIL —— 中继改动引入回归，请先修复再发布" % failed)
    sys.exit(1)
print("结果：全部 PASS —— 中继端点与预览行为与基线一致")
