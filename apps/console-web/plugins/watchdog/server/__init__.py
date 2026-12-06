"""Watchdog — server part. Mounted at /api/plugins/watchdog/ (console token; 404 when disabled).

Systems check items (axf.health@1, health.py): watchdog.host-pass-fresh, watchdog.dead-line.
"""
from __future__ import annotations

from fastapi import APIRouter

from . import health

router = APIRouter()
health.ensure()  # systems check items: the recovery watchdog's host pass is fresh, nothing dead holds the line
