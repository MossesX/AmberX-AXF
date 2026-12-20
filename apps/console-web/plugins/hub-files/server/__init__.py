"""Files for James's hub: resumable uploads of any size, the Files page's routes and the disk quota.
Mounted at /api/plugins/hub-files/ (console token). Split out of the MCP client plugin (Dec 2026).

Other hub plugins (gallery, landing page, ChatGPT connector) reach the store only through the capability
``axf.hub-files@1`` (server/plugin_services.py), never by importing this folder: with Files turned off they answer
that Files is off, and turning Files on again brings them back.
"""
from __future__ import annotations

from types import SimpleNamespace

import plugin_services

from . import files as _files

router = _files.router

# The capability other plugins read: the store (list, read, upload), the error type and the name check.
HUB_FILES = SimpleNamespace(
    store=_files.store,
    FilesError=_files.FilesError,
    clean_name=_files.clean_name,
    iso=_files._iso,
    refuse=_files._refuse,
)
plugin_services.provide("axf.hub-files@1", HUB_FILES, _files.FOLDER)
