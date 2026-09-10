from pathlib import Path

from config import Config
from drive_sync import (
    download_file,
    list_folder_images,
    local_path_for,
    pending_entries,
    read_manifest,
    write_manifest,
)


class FakeRequest:
    def __init__(self, payload):
        self.payload = payload

    def execute(self):
        return self.payload


class FakeFiles:
    def __init__(self, pages):
        self.pages = pages
        self.calls = []

    def list(self, **kwargs):
        self.calls.append(kwargs)
        return FakeRequest(self.pages[len(self.calls) - 1])

    def get_media(self, fileId):
        return FakeMediaRequest(fileId)


class FakeMediaRequest:
    def __init__(self, file_id):
        self.file_id = file_id


class FakeDownloader:
    def __init__(self, handle, request, chunksize):
        self.handle = handle
        self.request = request
        self.chunksize = chunksize
        self.chunks_written = 0

    def next_chunk(self):
        if self.chunks_written == 0:
            self.handle.write(b"test content")
            self.chunks_written += 1
            return None, False
        else:
            return None, True


class FakeCrashingDownloader:
    def __init__(self, handle, request, chunksize):
        self.handle = handle
        self.request = request
        self.chunksize = chunksize

    def next_chunk(self):
        raise IOError("simulated download failure")


class FakeService:
    def __init__(self, pages):
        self._files = FakeFiles(pages)

    def files(self):
        return self._files


def test_yields_every_image_across_pages():
    service = FakeService([
        {
            "files": [
                {"id": "a", "name": "1.jpg", "mimeType": "image/jpeg", "size": "10"},
            ],
            "nextPageToken": "page2",
        },
        {
            "files": [
                {"id": "b", "name": "2.png", "mimeType": "image/png", "size": "20"},
            ],
        },
    ])

    results = list(list_folder_images(service, "FOLDER"))

    assert [item["id"] for item in results] == ["a", "b"]


def test_skips_non_image_entries():
    service = FakeService([
        {
            "files": [
                {"id": "a", "name": "1.jpg", "mimeType": "image/jpeg", "size": "10"},
                {"id": "d", "name": "sub", "mimeType": "application/vnd.google-apps.folder"},
                {"id": "v", "name": "clip.mov", "mimeType": "video/quicktime"},
            ],
        },
    ])

    results = list(list_folder_images(service, "FOLDER"))

    assert [item["id"] for item in results] == ["a"]


def test_query_scopes_to_the_folder_and_excludes_trash():
    service = FakeService([{"files": []}])

    list(list_folder_images(service, "FOLDER"))

    query = service.files().calls[0]["q"]
    assert "'FOLDER' in parents" in query
    assert "trashed = false" in query


def test_second_page_is_requested_with_the_token():
    service = FakeService([
        {"files": [], "nextPageToken": "page2"},
        {"files": []},
    ])

    list(list_folder_images(service, "FOLDER"))

    calls = service.files().calls
    assert len(calls) == 2
    assert calls[0]["pageToken"] is None
    assert calls[1]["pageToken"] == "page2"


def test_local_path_is_keyed_by_file_id_and_keeps_the_extension(tmp_path):
    path = local_path_for(config_for(tmp_path), "abc123", "Foto Da Festa.JPG")

    assert path == tmp_path / "work" / "originals" / "abc123.jpg"


def test_manifest_roundtrips_the_original_drive_names(tmp_path):
    config = config_for(tmp_path)
    entries = [
        {"id": "abc123", "name": "Foto Da Festa.JPG", "mimeType": "image/jpeg", "size": "10"},
        {"id": "def456", "name": "Foto Da Festa.JPG", "mimeType": "image/jpeg", "size": "20"},
    ]

    write_manifest(config, entries)

    manifest = read_manifest(config)
    assert manifest["abc123"]["name"] == "Foto Da Festa.JPG"
    assert manifest["def456"]["name"] == "Foto Da Festa.JPG"


def test_a_missing_manifest_reads_as_empty(tmp_path):
    assert read_manifest(config_for(tmp_path)) == {}


def test_download_file_writes_complete_file_atomically(tmp_path, monkeypatch):
    import drive_sync
    monkeypatch.setattr(drive_sync, "MediaIoBaseDownload", FakeDownloader)

    service = FakeService([])
    destination = tmp_path / "photo.jpg"

    result = download_file(service, "file123", destination)

    assert result == destination
    assert destination.exists()
    assert destination.read_bytes() == b"test content"
    assert not (destination.with_suffix(destination.suffix + ".part")).exists()


def test_download_file_leaves_no_partial_on_crash(tmp_path, monkeypatch):
    import drive_sync
    monkeypatch.setattr(drive_sync, "MediaIoBaseDownload", FakeCrashingDownloader)

    service = FakeService([])
    destination = tmp_path / "photo.jpg"

    try:
        download_file(service, "file123", destination)
        assert False, "should have raised IOError"
    except IOError:
        pass

    assert not destination.exists()
    assert not (destination.with_suffix(destination.suffix + ".part")).exists()


def config_for(tmp_path) -> Config:
    return Config(
        project_id="p",
        bucket_name="b",
        drive_folder_id="f",
        credentials_path=tmp_path / "sa.json",
        work_dir=tmp_path / "work",
    )


def test_pending_entries_skips_originals_already_on_disk(tmp_path):
    config = config_for(tmp_path)
    config.originals_dir.mkdir(parents=True)
    (config.originals_dir / "have.jpg").write_bytes(b"x")

    pending = pending_entries(
        config,
        [
            {"id": "have", "name": "Already Here.jpg"},
            {"id": "want", "name": "Still Missing.jpg"},
        ],
    )

    assert [entry["id"] for entry in pending] == ["want"]


def test_pending_entries_returns_everything_when_nothing_is_downloaded(tmp_path):
    config = config_for(tmp_path)
    entries = [{"id": "a", "name": "1.jpg"}, {"id": "b", "name": "2.jpg"}]

    assert pending_entries(config, entries) == entries


def test_pending_entries_ignores_a_stale_part_file(tmp_path):
    """A .part is an interrupted download, not a finished one — refetch it."""
    config = config_for(tmp_path)
    config.originals_dir.mkdir(parents=True)
    (config.originals_dir / "half.jpg.part").write_bytes(b"partial")

    pending = pending_entries(config, [{"id": "half", "name": "Half.jpg"}])

    assert [entry["id"] for entry in pending] == ["half"]
