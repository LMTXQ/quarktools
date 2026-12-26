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


for case in [case_r1_defined, case_r2_undefined_warning, case_r3_link_subdir_paths,
             case_r4_fallback_paths, case_r5_enter_subdir]:
    case()
    print("")

if failed:
    print("结果：%d 项 FAIL —— 中继改动引入回归，请先修复再发布" % failed)
    sys.exit(1)
print("结果：全部 PASS —— quark_preview 行为与基线一致")
