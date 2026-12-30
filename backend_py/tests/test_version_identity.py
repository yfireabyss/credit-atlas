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


def test_update_script_channel_alias_and_check_report():
    """--channel dev/release 是 --ref main/release 的别名；--check 报告三条通道。"""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    text = open(os.path.join(root, "scripts", "update.sh"), encoding="utf-8").read()
    assert '--channel) CHANNEL="${2:-}"; shift 2' in text
    assert 'dev) REF="${REF:-main}"' in text
    assert 'release) REF="${REF:-release}"' in text
    assert "发布通道：最新 Release" in text
    assert "分支 $_b：有新提交" in text
    assert "for _b in main release" in text


def test_release_workflow_requires_tag_on_release_branch():
    """发版只能在 release 分支的提交上打 tag；workflow 必须校验。"""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    text = open(os.path.join(root, ".github", "workflows", "release.yml"), encoding="utf-8").read()
    assert "refs/remotes/origin/release" in text
    assert "merge-base --is-ancestor" in text
    assert "不在 release 分支上" in text


def test_branch_convention_documented():
    """branch 规约：main 不改 VERSION，release 上打字；tag 只能打在 release。"""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    text = open(os.path.join(root, "AGENTS.md"), encoding="utf-8").read()
    assert "分支规约（强制）" in text
    assert "只维护两条长期分支" in text
    assert "永远不改 `VERSION`、不打 tag、不建 Release" in text
    assert "不得直接写业务代码" in text
    assert "只允许「改 `VERSION` + 写 CHANGELOG + 重建 manifest」" in text
