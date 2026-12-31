"""DSH 供应插件托管与自定义模型 API 兼容层单测。"""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import dsh_bundle as db  # noqa: E402
from app import dsh_compat as dc  # noqa: E402


def test_bridge_off_readonly(monkeypatch):
    monkeypatch.delenv("DSH_PROFILE_DIR", raising=False)
    monkeypatch.delenv("DSH_SSH_ALIAS", raising=False)
    st = db.status()
    assert st["bridgeMode"] == "off"
    assert st["writable"] is False
    assert st["installed"] == []
    with pytest.raises(db.DshBridgeError) as e:
        db.disable("dsh-connect-workbuddy")
    assert e.value.status == 503


def test_semver_engine_compatible():
    assert db.engine_compatible(">=0.1.7-rc.1 <0.4.0-0", "0.3.0-rc.3") is True
    assert db.engine_compatible(">=0.1.7-rc.1 <0.4.0-0", "0.4.1-alpha.1") is False
    assert db.engine_compatible("", "0.4.1-alpha.1") is True


def test_patch_text_edit_preserves_comments_and_other_rows():
    sample = """# 顶部注释
- id: dsh-connect-workbuddy
  name: dsh-connect-workbuddy
  config:
    regions:
      cn:
        enabled: true

# 保留此注释
- id: llm-pi-ai
  config:
    providers: {}
"""
    new, hit = db._patch_text_edit(sample, "dsh-connect-workbuddy", "config",
                                   config={"regions": {"cn": {"enabled": False}}})
    assert hit is True
    assert "# 顶部注释" in new and "# 保留此注释" in new
    assert "enabled: false" in new
    assert "- id: llm-pi-ai" in new
    disabled, hit2 = db._patch_text_edit(new, "dsh-connect-workbuddy", "disable")
    assert hit2 is True
    assert "dsh-connect-workbuddy" not in disabled
    assert "- id: llm-pi-ai" in disabled
    enabled, hit3 = db._patch_text_edit(disabled, "dsh-connect-workbuddy", "enable",
                                        name="dsh-connect-workbuddy")
    assert hit3 is False
    assert "- id: dsh-connect-workbuddy" in enabled


def test_install_config_uninstall_local(tmp_path, monkeypatch):
    profile = tmp_path / "web"
    (profile / "node_modules" / "dsh-connect-workbuddy").mkdir(parents=True)
    pkg = {"name": "dsh-profile-web", "dependencies": {}, "dsh": {"profile": {"bundles": []}}}
    (profile / "package.json").write_text(json.dumps(pkg), encoding="utf-8")
    (profile / "cordis.patch.yml").write_text("# 保留注释\n- id: llm-pi-ai\n  config: {}\n", encoding="utf-8")
    nm = profile / "node_modules" / "dsh-connect-workbuddy"
    (nm / "package.json").write_text(json.dumps({
        "name": "dsh-connect-workbuddy", "version": "5.40.3",
        "displayName": "DSH Connect WorkBuddy", "dsh": {"bundle": {"patch": "./cordis.patch.yml"}}
    }), encoding="utf-8")
    (nm / "cordis.patch.yml").write_text("- insert:\n    - id: dsh-connect-workbuddy\n      name: dsh-connect-workbuddy\n", encoding="utf-8")
    monkeypatch.setenv("DSH_PROFILE_DIR", str(profile))
    monkeypatch.delenv("DSH_SSH_ALIAS", raising=False)
    monkeypatch.setenv("DATA_DIR", str(tmp_path / "data"))

    r = db.install("dsh-connect-workbuddy", "link:/home/fireabyss/31-Projects/dsh-connect-workbuddy")
    assert r["ok"] and r["enabled"]
    pj = json.loads((profile / "package.json").read_text(encoding="utf-8"))
    assert "dsh-connect-workbuddy" in pj["dependencies"]
    assert "dsh-connect-workbuddy" in pj["dsh"]["profile"]["bundles"]
    assert "DSH Connect WorkBuddy" in (profile / "cordis.patch.yml").read_text(encoding="utf-8")

    assert db.set_config("dsh-connect-workbuddy", {"regions": {"cn": {"enabled": True}}})["ok"]
    det = db.detail("dsh-connect-workbuddy")
    assert det["patchRow"]["config"]["regions"]["cn"]["enabled"] is True
    assert "# 保留注释" in (profile / "cordis.patch.yml").read_text(encoding="utf-8")

    assert db.disable("dsh-connect-workbuddy")["enabled"] is False
    assert db.enable("dsh-connect-workbuddy")["enabled"] is True
    assert db.uninstall("dsh-connect-workbuddy")["installed"] is False
    pj2 = json.loads((profile / "package.json").read_text(encoding="utf-8"))
    assert "dsh-connect-workbuddy" not in pj2["dependencies"]
    assert "- id: llm-pi-ai" in (profile / "cordis.patch.yml").read_text(encoding="utf-8")


@pytest.mark.parametrize("bad", ["bash -c whoami", "../etc/passwd", "ftp://x/y", "link:/../../etc", "x;rm -rf /"])
def test_reject_bad_source(bad):
    with pytest.raises(db.DshBridgeError) as e:
        db.validate_source(bad)
    assert e.value.status == 400


def test_normalize_openai_body_and_patch():
    body = dc.normalize_openai_body({"model": "m", "max_completion_tokens": 123, "reasoning_effort": "high"})
    assert body["max_tokens"] == 123 and body["reasoning_effort"] == "high"
    out = dc.dsh_provider_patch("http://127.0.0.1:3100")
    assert out["baseURL"] == "http://127.0.0.1:3100/v1"
    assert out["apiKeyEnv"] == "CREDIT_ATLAS_API_KEY"
    assert 'api: "openai-completions"' in out["patchYaml"]
