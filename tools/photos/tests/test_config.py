import os
from pathlib import Path

import pytest

import config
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


# --- Loading a .env file -----------------------------------------------------


def dotenv_body(creds: Path, project: str = "from-dotenv") -> str:
    return (
        f"GCP_PROJECT={project}\n"
        "PHOTOS_BUCKET=bucket-from-dotenv\n"
        "DRIVE_FOLDER_ID=folder-from-dotenv\n"
        f"GOOGLE_APPLICATION_CREDENTIALS={creds}\n"
    )


def clear_required(monkeypatch) -> None:
    for name in config.REQUIRED_VARS:
        monkeypatch.delenv(name, raising=False)


def test_reads_configuration_from_a_dotenv_file(tmp_path, monkeypatch, creds):
    env_file = tmp_path / ".env"
    env_file.write_text(dotenv_body(creds))
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    clear_required(monkeypatch)

    result = Config.from_env()

    assert result.project_id == "from-dotenv"
    assert result.bucket_name == "bucket-from-dotenv"
    assert result.drive_folder_id == "folder-from-dotenv"


def test_an_exported_variable_beats_the_dotenv_file(tmp_path, monkeypatch, creds):
    """Overriding one value for a single run must not require editing .env."""
    env_file = tmp_path / ".env"
    env_file.write_text(dotenv_body(creds))
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    clear_required(monkeypatch)
    monkeypatch.setenv("GCP_PROJECT", "from-the-shell")

    result = Config.from_env()

    assert result.project_id == "from-the-shell"
    assert result.bucket_name == "bucket-from-dotenv"


def test_an_explicit_env_never_touches_the_dotenv_file(tmp_path, monkeypatch, creds):
    """Tests pass an explicit mapping; leaking .env into it would make them
    pass or fail depending on the developer's machine."""
    env_file = tmp_path / ".env"
    env_file.write_text(dotenv_body(creds, project="should-never-be-read"))
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    clear_required(monkeypatch)

    result = Config.from_env(base_env(creds))

    assert result.project_id == "casamento-mari-joao"
    assert os.environ.get("GCP_PROJECT") is None


def test_a_missing_dotenv_file_is_not_an_error(tmp_path, monkeypatch, creds):
    monkeypatch.setattr(config, "ENV_FILE", tmp_path / "absent.env")
    for name, value in base_env(creds).items():
        monkeypatch.setenv(name, value)

    assert Config.from_env().project_id == "casamento-mari-joao"


# --- Download concurrency ----------------------------------------------------


def test_download_workers_defaults_to_twelve(creds):
    """Measured: each Drive stream is capped near 2.1 MB/s regardless of how
    many run, so 12 saturates an ordinary connection."""
    assert Config.from_env(base_env(creds)).download_workers == 12


def test_download_workers_is_overridable(creds):
    env = base_env(creds) | {"DOWNLOAD_WORKERS": "10"}
    assert Config.from_env(env).download_workers == 10


def test_download_workers_never_drops_below_one(creds):
    """A zero or negative value would mean 'download nothing', silently."""
    env = base_env(creds) | {"DOWNLOAD_WORKERS": "0"}
    assert Config.from_env(env).download_workers == 1


def test_download_workers_is_capped(creds):
    """Guards against a typo spawning hundreds of threads at Drive."""
    env = base_env(creds) | {"DOWNLOAD_WORKERS": "500"}
    assert Config.from_env(env).download_workers == 24


# --- Stage 2 concurrency -----------------------------------------------------


def test_process_workers_defaults_to_six(creds):
    assert Config.from_env(base_env(creds)).process_workers == 6


def test_process_workers_is_overridable(creds):
    env = base_env(creds) | {"PROCESS_WORKERS": "3"}
    assert Config.from_env(env).process_workers == 3


def test_process_workers_never_drops_below_one(creds):
    env = base_env(creds) | {"PROCESS_WORKERS": "0"}
    assert Config.from_env(env).process_workers == 1


def test_process_workers_is_capped(creds):
    """Each worker holds a decoded bitmap (~100MB for a 16MP JPEG), so this
    cap is set by memory, not by core count."""
    env = base_env(creds) | {"PROCESS_WORKERS": "500"}
    assert Config.from_env(env).process_workers == 12
