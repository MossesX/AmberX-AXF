"""Tests for server/media.py: writing attachments out of base64, and serving them back with Range support.

media.py imports nothing from its siblings, so it is loaded straight from its file: these tests do not depend on
the rest of the server package.
"""
import base64
import importlib.util
import os
import sys
from pathlib import Path

import pytest

_SPEC = importlib.util.spec_from_file_location("tt_media", Path(__file__).resolve().parents[1] / "media.py")
media = importlib.util.module_from_spec(_SPEC)
sys.modules["tt_media"] = media
_SPEC.loader.exec_module(media)


def b64(data: bytes, wrap: int = 0) -> str:
    text = base64.b64encode(data).decode()
    if wrap:
        text = "\n".join(text[i:i + wrap] for i in range(0, len(text), wrap))
    return text


@pytest.fixture()
def data_dir(tmp_path: Path) -> Path:
    root = tmp_path / "data"
    root.mkdir()
    return root


def thread_dir(root: Path, thread: str = "t1") -> Path:
    return root / "media" / thread


# ---------------------------------------------------------------- kind_of


@pytest.mark.parametrize("ctype,kind", [
    ("image/jpeg", "image"), ("IMAGE/PNG; name=a.png", "image"), ("video/mp4", "video"), ("video/3gpp", "video"),
    ("audio/amr", "audio"), ("application/ogg", "audio"), ("text/plain", "file"), ("application/smil", "file"),
    ("", "file"), (None, "file"), ("garbage", "file"),
])
def test_kind_of(ctype, kind):
    assert media.kind_of(ctype) == kind


# ---------------------------------------------------------------- save_part


def test_save_part_writes_decoded_bytes_and_describes_file(data_dir):
    payload = os.urandom(5000)
    info = media.save_part(b64(payload), "image/jpeg", "IMG_1.jpg", thread_dir(data_dir), "m12-p3")
    assert set(info) == {"filename", "path", "content_type", "size_bytes"}
    assert info["content_type"] == "image/jpeg"
    assert info["size_bytes"] == len(payload)
    assert info["filename"].startswith("m12-p3-") and info["filename"].endswith(".jpg")
    assert info["path"] == f"media/t1/{info['filename']}"
    assert (data_dir / info["path"]).read_bytes() == payload


def test_save_part_explicit_data_dir(data_dir):
    dest = data_dir / "media" / "deep" / "t9"
    info = media.save_part(b64(b"abc"), "text/plain", None, dest, "s", data_dir=data_dir)
    assert info["path"] == f"media/deep/t9/{info['filename']}"


def test_save_part_decodes_in_chunks_with_line_breaks(data_dir, monkeypatch):
    monkeypatch.setattr(media, "B64_CHUNK", 7)  # forces chunks that split base64 quads and line breaks
    payload = os.urandom(1234)
    info = media.save_part(b64(payload, wrap=76), "video/mp4", None, thread_dir(data_dir), "v")
    assert (data_dir / info["path"]).read_bytes() == payload
    assert info["filename"].endswith(".mp4")


def test_save_part_accepts_bytes_and_iterables(data_dir):
    payload = b"hello world, this is an attachment"
    text = b64(payload)
    a = media.save_part(text.encode(), "text/plain", None, thread_dir(data_dir), "a")
    b = media.save_part(iter([text[:5], text[5:11].encode(), text[11:]]), "text/plain", None, thread_dir(data_dir), "b")
    assert (data_dir / a["path"]).read_bytes() == payload
    assert (data_dir / b["path"]).read_bytes() == payload


def test_save_part_tolerates_missing_padding(data_dir):
    info = media.save_part(b64(b"ab").rstrip("="), "text/plain", None, thread_dir(data_dir), "p")
    assert (data_dir / info["path"]).read_bytes() == b"ab"


def test_save_part_rejects_bad_base64_and_leaves_nothing(data_dir):
    dest = thread_dir(data_dir)
    with pytest.raises(ValueError):
        media.save_part("not*base64!!", "image/png", None, dest, "bad")
    assert list(dest.iterdir()) == []


def test_identical_bytes_same_stem_make_one_file(data_dir):
    payload = os.urandom(300)
    first = media.save_part(b64(payload), "image/png", None, thread_dir(data_dir), "m1-p1")
    second = media.save_part(b64(payload, wrap=60), "image/png", None, thread_dir(data_dir), "m1-p1")
    assert first == second
    assert len(list(thread_dir(data_dir).iterdir())) == 1


def test_different_bytes_same_stem_make_two_files(data_dir):
    a = media.save_part(b64(b"one"), "image/png", None, thread_dir(data_dir), "m1-p1")
    b = media.save_part(b64(b"two"), "image/png", None, thread_dir(data_dir), "m1-p1")
    assert a["filename"] != b["filename"]
    assert (data_dir / a["path"]).read_bytes() == b"one"
    assert (data_dir / b["path"]).read_bytes() == b"two"


def test_name_never_reaches_the_path(data_dir):
    info = media.save_part(b64(b"x"), "image/jpeg", "../../../etc/passwd.jpg", thread_dir(data_dir), "../../evil/stem")
    assert "/" not in info["filename"] and ".." not in info["filename"]
    assert info["path"].startswith("media/t1/")
    assert (data_dir / info["path"]).is_file()
    assert sorted(p.name for p in data_dir.iterdir()) == ["media"]


@pytest.mark.parametrize("ctype,name,want_type,want_ext", [
    ("image/jpeg", "photo.png", "image/jpeg", ".jpg"),              # declared type wins over the name
    ("application/octet-stream", "clip.MP4", "video/mp4", ".mp4"),  # generic type: the name's extension decides
    ("", "voice.amr", "audio/amr", ".amr"),
    (None, None, "application/octet-stream", ".bin"),
    ("application/octet-stream", "weird.<script>", "application/octet-stream", ".bin"),
    ("text/x-vcard; charset=utf-8", "contact.vcf", "text/x-vcard", ".vcf"),
    ("image/heic", None, "image/heic", ".heic"),
])
def test_type_and_extension(data_dir, ctype, name, want_type, want_ext):
    info = media.save_part(b64(b"data"), ctype, name, thread_dir(data_dir), "s")
    assert info["content_type"] == want_type
    assert info["filename"].endswith(want_ext)


def test_dest_outside_data_dir_is_refused(tmp_path, data_dir):
    with pytest.raises(media.MediaPathError):
        media.save_part(b64(b"x"), "image/png", None, tmp_path / "elsewhere", "s", data_dir=data_dir)


def test_empty_stem_falls_back(data_dir):
    info = media.save_part(b64(b"x"), "image/png", None, thread_dir(data_dir), "///")
    assert info["filename"].startswith("part-")


# ---------------------------------------------------------------- remove_files


def test_remove_files_deletes_and_prunes_empty_folders(data_dir):
    a = media.save_part(b64(b"a"), "image/png", None, thread_dir(data_dir, "t1"), "a")
    b = media.save_part(b64(b"b"), "image/png", None, thread_dir(data_dir, "t2"), "b")
    result = media.remove_files(data_dir, [a["path"], "media/t1/gone.png"])
    assert result == {"removed": 1, "missing": 1, "refused": 0}
    assert not thread_dir(data_dir, "t1").exists()
    assert (data_dir / b["path"]).is_file()
    assert data_dir.is_dir()


def test_remove_files_refuses_paths_outside(tmp_path, data_dir):
    outside = tmp_path / "keep.txt"
    outside.write_text("keep")
    result = media.remove_files(data_dir, ["../keep.txt", str(outside), "", "."])
    assert result["refused"] == 4 and result["removed"] == 0
    assert outside.read_text() == "keep"


# ---------------------------------------------------------------- open_range


@pytest.fixture()
def video(data_dir):
    payload = bytes(range(256)) * 40  # 10240 bytes
    info = media.save_part(b64(payload), "video/mp4", None, thread_dir(data_dir), "vid")
    return info["path"], payload


def body(served) -> bytes:
    return b"".join(served.iter_bytes(chunk_size=1000))


def test_open_range_whole_file(data_dir, video):
    path, payload = video
    served = media.open_range(data_dir, path, None)
    assert served.status == 200
    assert served.media_type == "video/mp4"
    assert served.headers["Accept-Ranges"] == "bytes"
    assert served.headers["Content-Length"] == str(len(payload))
    assert body(served) == payload


@pytest.mark.parametrize("header,start,end", [
    ("bytes=0-1", 0, 1),            # what Safari asks first
    ("bytes=100-", 100, 10239),
    ("bytes=-500", 9740, 10239),
    ("bytes=5000-99999", 5000, 10239),
    ("bytes=-999999", 0, 10239),
])
def test_open_range_partial(data_dir, video, header, start, end):
    path, payload = video
    served = media.open_range(data_dir, path, header)
    assert served.status == 206
    assert served.headers["Content-Range"] == f"bytes {start}-{end}/{len(payload)}"
    assert served.headers["Content-Length"] == str(end - start + 1)
    assert body(served) == payload[start:end + 1]


@pytest.mark.parametrize("header", ["bytes=10240-", "bytes=99999-100000", "bytes=-0"])
def test_open_range_unsatisfiable(data_dir, video, header):
    path, payload = video
    served = media.open_range(data_dir, path, header)
    assert served.status == 416
    assert served.headers["Content-Range"] == f"bytes */{len(payload)}"
    assert body(served) == b""


@pytest.mark.parametrize("header", ["items=0-1", "bytes=0-1,5-6", "bytes=9-3", "bytes=-"])
def test_open_range_ignores_headers_it_does_not_handle(data_dir, video, header):
    path, payload = video
    served = media.open_range(data_dir, path, header)
    assert served.status == 200
    assert body(served) == payload


@pytest.mark.parametrize("bad", ["../secret.txt", "media/../../secret.txt", "/etc/passwd", "", "media/t1/\x00x"])
def test_open_range_refuses_paths_leaving_data_dir(tmp_path, data_dir, bad):
    (tmp_path / "secret.txt").write_text("secret")
    with pytest.raises(media.MediaPathError):
        media.open_range(data_dir, bad, None)


def test_open_range_refuses_symlink_out(tmp_path, data_dir):
    (tmp_path / "secret.txt").write_text("secret")
    (data_dir / "media").mkdir()
    (data_dir / "media" / "link.jpg").symlink_to(tmp_path / "secret.txt")
    with pytest.raises(media.MediaPathError):
        media.open_range(data_dir, "media/link.jpg", None)


def test_open_range_missing_file(data_dir):
    with pytest.raises(FileNotFoundError):
        media.open_range(data_dir, "media/t1/nope.jpg", None)


def test_open_range_sends_unsafe_types_as_downloads(data_dir):
    info = media.save_part(b64(b"<script>alert(1)</script>"), "text/html", "x.html", thread_dir(data_dir), "h")
    served = media.open_range(data_dir, info["path"], None)
    assert served.media_type == "application/octet-stream"
    assert served.headers["Content-Disposition"].startswith("attachment;")
    assert "sandbox" in served.headers["Content-Security-Policy"]


def test_response_through_fastapi(data_dir, video):
    fastapi = pytest.importorskip("fastapi")
    from fastapi import Request
    from fastapi.testclient import TestClient

    path, payload = video
    app = fastapi.FastAPI()

    @app.get("/media/{rel:path}")
    def serve(rel: str, request: Request):
        try:
            return media.open_range(data_dir, rel, request.headers.get("range")).response()
        except (media.MediaPathError, FileNotFoundError):
            raise fastapi.HTTPException(404)

    with TestClient(app) as client:
        full = client.get(f"/media/{path}")
        assert full.status_code == 200 and full.content == payload
        part = client.get(f"/media/{path}", headers={"Range": "bytes=10-19"})
        assert part.status_code == 206 and part.content == payload[10:20]
        assert part.headers["content-range"] == f"bytes 10-19/{len(payload)}"
        assert client.get(f"/media/{path}", headers={"Range": "bytes=999999-"}).status_code == 416
        assert client.get("/media/media/t1/missing.mp4").status_code == 404
