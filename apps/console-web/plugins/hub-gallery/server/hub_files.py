"""James's Files, reached through the capability ``axf.hub-files@1`` (the Files plugin), never by its folder.

``F`` reads like the files module did (``F.store()``, ``F.FilesError``, ``F.clean_name``, ``F.iso``). While the Files
plugin is off or not installed, every use answers 503 with a sentence that says so, and turning Files on again brings
this plugin back with nothing else to do.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException

import plugin_services

CAPABILITY = "axf.hub-files@1"


class FilesOff(HTTPException):
    def __init__(self) -> None:
        super().__init__(503, "Files is turned off. Turn the Files plugin on in Settings → Plugins to use this.")


class _Files:
    def __getattr__(self, name: str) -> Any:
        impl = plugin_services.get(CAPABILITY)
        if impl is None:
            raise FilesOff()
        return getattr(impl, name)

    @property
    def on(self) -> bool:
        return plugin_services.get(CAPABILITY) is not None


F = _Files()
