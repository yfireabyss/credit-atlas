"""版本身份测试：版本号只在发版时变化，日常改动以提交编号指代。"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from app import version as ver


def test_commit_falls_back_to_commit_file(tmp_path, monkeypatch):
    monkeypatch.delenv("APP_COMMIT", raising=False)
    monkeypatch.setattr(ver, "_ROOT", str(tmp_path))
    (tmp_path / "COMMIT").write_text("abc1234def5678\n", encoding="utf-8")
    assert ver.commit() == "abc1234def5678"


def test_commit_prefers_env(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_COMMIT", "env-commit-1234")
    monkeypatch.setattr(ver, "_ROOT", str(tmp_path))
    (tmp_path / "COMMIT").write_text("file-commit\n", encoding="utf-8")
    assert ver.commit() == "env-commit-1234"


def test_commit_empty_when_unknown(tmp_path, monkeypatch):
    monkeypatch.delenv("APP_COMMIT", raising=False)
    monkeypatch.setattr(ver, "_ROOT", str(tmp_path))
    assert ver.commit() == ""


def test_version_reads_version_file(tmp_path, monkeypatch):
    monkeypatch.delenv("APP_VERSION", raising=False)
    (tmp_path / "VERSION").write_text("0.2.6\n", encoding="utf-8")
    monkeypatch.setattr(ver, "_ROOT", str(tmp_path))
    assert ver.version() == "0.2.6"


def test_info_reports_commit():
    info = ver.info()
    assert "commit" in info and "version" in info


def test_update_script_compares_commit_when_version_equal():
    """同版本不同提交也要更新：update.sh 必须按提交编号比对，而不是只看版本号。"""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    text = open(os.path.join(root, "scripts", "update.sh"), encoding="utf-8").read()
    assert '_tgt_commit="$(head -1 "$SRC/COMMIT"' in text
    assert '_cur_id="$(head -1 COMMIT' in text
    assert '当前已是最新（$CURRENT.${_cur_id:0:7}）' in text
    # 版本号相同不得直接退出（要按提交编号判断）
    assert 'say "当前已是 $CURRENT，无需更新"' not in text


def test_build_id_is_version_plus_commit(tmp_path, monkeypatch):
    """开发版标识：发布版本 + 提交码，形如 0.2.6.5805fd5。"""
    monkeypatch.delenv("APP_VERSION", raising=False)
    monkeypatch.delenv("APP_COMMIT", raising=False)
    monkeypatch.setattr(ver, "_ROOT", str(tmp_path))
    (tmp_path / "VERSION").write_text("0.2.6\n", encoding="utf-8")
    (tmp_path / "COMMIT").write_text("5805fd5aaaaaa\n", encoding="utf-8")
    assert ver.build_id() == "0.2.6.5805fd5"
    assert ver.info()["build"] == "0.2.6.5805fd5"


def test_build_id_without_commit_is_version(tmp_path, monkeypatch):
    monkeypatch.delenv("APP_VERSION", raising=False)
    monkeypatch.delenv("APP_COMMIT", raising=False)
    monkeypatch.setattr(ver, "_ROOT", str(tmp_path))
    (tmp_path / "VERSION").write_text("0.2.6\n", encoding="utf-8")
    assert ver.build_id() == "0.2.6"


def test_update_script_supports_ref_channel():
    """开发通道：--ref main 部署分支最新提交，不靠发版。"""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    text = open(os.path.join(root, "scripts", "update.sh"), encoding="utf-8").read()
    assert "--ref) REF=" in text
    assert "$API/tarball/${REF:-v$TARGET}" in text
    assert "$API/commits/$REF" in text


def test_update_script_derives_sha_from_tarball_root():
    """分支通道的提交号兜底来源：tarball 顶层目录名（不依赖可能被限流的 API）。"""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    text = open(os.path.join(root, "scripts", "update.sh"), encoding="utf-8").read()
    assert "_tar_root=" in text
    assert "grep -oE '[0-9a-f]{7,40}$'" in text
    assert "$SRC/COMMIT" in text
