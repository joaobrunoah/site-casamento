from pathlib import Path

import pytest

from config import Config, ConfigError


def base_env(creds: Path) -> dict:
    return {
        "GCP_PROJECT": "casamento-mari-joao",
        "PHOTOS_BUCKET": "casamento-mari-joao.appspot.com",
        "DRIVE_FOLDER_ID": "1AbCdEf",
        "GOOGLE_APPLICATION_CREDENTIALS": str(creds),
    }


@pytest.fixture
def creds(tmp_path: Path) -> Path:
    path = tmp_path / "sa.json"
    path.write_text("{}")
    return path


def test_from_env_reads_required_values(creds):
    config = Config.from_env(base_env(creds))
    assert config.project_id == "casamento-mari-joao"
    assert config.bucket_name == "casamento-mari-joao.appspot.com"
    assert config.drive_folder_id == "1AbCdEf"
    assert config.credentials_path == creds


def test_from_env_applies_documented_defaults(creds):
    config = Config.from_env(base_env(creds))
    assert config.thumb_edge == 500
    assert config.large_edge == 1600
    assert config.face_crop_size == 200
    assert config.face_crop_padding == 0.3
    assert config.match_threshold == 0.55
    assert config.cluster_threshold == 0.55
    assert config.storage_prefix == "photos"


def test_thresholds_are_overridable(creds):
    env = base_env(creds) | {"MATCH_THRESHOLD": "0.62", "CLUSTER_THRESHOLD": "0.48"}
    config = Config.from_env(env)
    assert config.match_threshold == 0.62
    assert config.cluster_threshold == 0.48


def test_missing_variables_are_all_reported_at_once(creds):
    env = base_env(creds)
    del env["GCP_PROJECT"]
    del env["DRIVE_FOLDER_ID"]
    with pytest.raises(ConfigError) as excinfo:
        Config.from_env(env)
    message = str(excinfo.value)
    assert "GCP_PROJECT" in message
    assert "DRIVE_FOLDER_ID" in message


def test_missing_credentials_file_is_rejected(tmp_path):
    env = base_env(tmp_path / "nope.json")
    with pytest.raises(ConfigError, match="not found"):
        Config.from_env(env)


def test_originals_dir_lives_under_work_dir(creds, tmp_path):
    env = base_env(creds) | {"PHOTOS_WORK_DIR": str(tmp_path / "work")}
    config = Config.from_env(env)
    assert config.originals_dir == tmp_path / "work" / "originals"


def test_blob_path_joins_under_the_storage_prefix(creds):
    config = Config.from_env(base_env(creds))
    assert config.blob_path("fileid", "thumb.jpg") == "photos/fileid/thumb.jpg"
