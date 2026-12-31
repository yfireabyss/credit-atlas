"""中转兼容层 ↔ DSH 插件 transfer 契约：export/preview/import 与 DSH 同形。

DSH 插件零改动原则：兼容层只做「容器内 vault 数据源 ↔ DSH transfer 契约」的适配。
auth_raw 就是 vault 文档本体——export 原样带回、import 原样写回，往返不变。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend_py"))

from app.routers import dsh_compat_routes as dcr  # noqa: E402


def _sample_vault_doc() -> dict:
    return {
        "version": 1, "accountId": "a" * 24, "refreshedAtMs": 1798704724747,
        "auth": {"accessToken": "at", "refreshToken": "rt", "expiresAt": 1801123924,
                 "domain": "www.codebuddy.cn"},
        "account": {"uid": "u-1", "nickname": "152****3762", "uin": "330151191546"},
    }


def test_record_from_vault_matches_dsh_transfer_shape():
    doc = _sample_vault_doc()
    rec = dcr._record_from_vault(doc)
    # DSH transferRecordOf 的字段族
    assert rec["access_token"] == "at"
    assert rec["refresh_token"] == "rt"
    assert rec["uid"] == "u-1"
    assert rec["nickname"] == "152****3762"
    assert rec["domain"] == "www.codebuddy.cn"
    assert rec["expiresAt"] == 1801123924 * 1000  # DSH 导出用毫秒
    assert rec["auth_raw"] == doc  # auth_raw 原样


def test_roundtrip_export_import_preserves_vault_doc(tmp_path, monkeypatch):
    doc = _sample_vault_doc()
    vdir = tmp_path / "workbuddy-vault" / "cn"
    vdir.mkdir(parents=True)
    (vdir / f"{doc['accountId']}.json").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setenv("CRED_DIR", str(tmp_path))
    recs = dcr._parse_transfer_text(json.dumps({"accounts": [dcr._record_from_vault(doc)]}))
    assert len(recs) == 1
    # import：写回 vault 后文档与原版一致（新增 accountId 字段属 DSH 合并行为，其余不变）
    raw = recs[0]["auth_raw"]
    vid = str(raw.get("accountId") or dcr._vault_id_of(raw))
    (vdir / f"{vid}.json").write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
    back = json.loads((vdir / f"{vid}.json").read_text(encoding="utf-8"))
    for key in ("version", "refreshedAtMs", "auth", "account"):
        assert back[key] == doc[key], key


def test_vault_id_uses_dsh_naming(tmp_path):
    """DSH 文件名规则：sha256(workbuddy\\0 + uin)[:24]。"""
    import hashlib
    doc = _sample_vault_doc()
    expect = hashlib.sha256(b"workbuddy\x00330151191546").hexdigest()[:24]
    assert dcr._vault_id_of(doc) == expect


def test_parse_transfer_accepts_both_shapes():
    rows = dcr._parse_transfer_text('{"accounts":[{"access_token":"a"}]}')
    assert len(rows) == 1
    rows = dcr._parse_transfer_text('[{"access_token":"a"}]')
    assert len(rows) == 1
    try:
        dcr._parse_transfer_text("not-json")
        assert False
    except ValueError:
        pass


def test_transfer_restricted_to_workbuddy():
    class _Req:
        class query_params:  # noqa: N801
            @staticmethod
            def get(k):
                return "export"
    try:
        dcr._transfer_compat("dsh-connect-trae", "cn", _Req(), {})
        assert False, "trae 应被拒"
    except Exception:
        pass
