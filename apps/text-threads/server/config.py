"""Server configuration, read from the environment.

Everything the server writes (uploaded backups, extracted media) lives under
``data_dir``, a private folder outside any web root. Files in it are only ever
served through the API, after the admin or share-token check.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

DEFAULT_DATA_DIR = "~/hub/data/text-threads"
DEFAULT_PUBLIC_URL = "https://johnny.amberxai.com"
DEFAULT_CHUNK_BYTES = 5 * 1024 * 1024


@dataclass(frozen=True)
class Config:
    """Settings for one server process."""

    data_dir: Path
    """Private data folder (TT_DATA_DIR)."""

    database_url: str
    """Postgres connection string (TT_DATABASE_URL). Empty when not set."""

    public_url: str = DEFAULT_PUBLIC_URL
    """Public base URL, no trailing slash (TT_PUBLIC_URL). Share links are built on it."""

    chunk_bytes: int = DEFAULT_CHUNK_BYTES
    """Size of one upload chunk in bytes (TT_CHUNK_BYTES)."""

    own_numbers: tuple[str, ...] = ()
    """The owner's own phone numbers (TT_OWN_NUMBERS, comma list). Optional."""

    @property
    def uploads_dir(self) -> Path:
        """Where uploaded backup files and their chunks are kept."""
        return self.data_dir / "uploads"

    @property
    def media_dir(self) -> Path:
        """Where attachments pulled out of a backup are kept."""
        return self.data_dir / "media"

    def ensure_dirs(self) -> None:
        """Create the data folders, readable by the server user only."""
        for path in (self.data_dir, self.uploads_dir, self.media_dir):
            path.mkdir(parents=True, exist_ok=True, mode=0o700)

    def require_database_url(self) -> str:
        """Return the database URL, or fail with a clear message when it is not set."""
        if not self.database_url:
            raise RuntimeError("TT_DATABASE_URL is not set")
        return self.database_url

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Config:
        """Build a Config from ``env`` (default: the process environment)."""
        env = os.environ if env is None else env

        def value(name: str, default: str = "") -> str:
            return (env.get(name) or "").strip() or default

        raw_chunk = value("TT_CHUNK_BYTES")
        if raw_chunk:
            try:
                chunk_bytes = int(raw_chunk)
            except ValueError:
                raise ValueError(f"TT_CHUNK_BYTES must be a whole number of bytes, got {raw_chunk!r}") from None
            if chunk_bytes <= 0:
                raise ValueError(f"TT_CHUNK_BYTES must be greater than zero, got {chunk_bytes}")
        else:
            chunk_bytes = DEFAULT_CHUNK_BYTES

        return cls(
            data_dir=Path(value("TT_DATA_DIR", DEFAULT_DATA_DIR)).expanduser().resolve(),
            database_url=value("TT_DATABASE_URL"),
            public_url=value("TT_PUBLIC_URL", DEFAULT_PUBLIC_URL).rstrip("/"),
            chunk_bytes=chunk_bytes,
            own_numbers=tuple(n.strip() for n in value("TT_OWN_NUMBERS").split(",") if n.strip()),
        )


@lru_cache(maxsize=1)
def get_config() -> Config:
    """The process-wide Config, read from the environment once."""
    return Config.from_env()
