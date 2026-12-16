import sys
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import monthly_version_updater as mvu  # noqa: E402


def test_is_stable_version_filters_prereleases() -> None:
    assert mvu.is_stable_version("22.24.0") is True
    assert mvu.is_stable_version("v1.2.3-bookworm-slim") is True
    assert mvu.is_stable_version("1.2.3-rc.1") is False
    assert mvu.is_stable_version("2.0.0-alpha.1") is False
    assert mvu.is_stable_version("3.1.0b2") is False


def test_compare_versions_ordering() -> None:
    assert mvu.compare_versions("1.2.3", "1.2.4") == -1
    assert mvu.compare_versions("v2.0.0", "2.0.0") == 0
    assert mvu.compare_versions("3.1.0", "3.0.9") == 1


def test_version_policy_handles_missing_file(tmp_path: Path) -> None:
    policy = mvu.VersionPolicy.load(tmp_path)
    assert policy.max_versions == {}
    assert policy.should_skip("anything") is False
