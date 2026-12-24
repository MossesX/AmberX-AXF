# Handoff Dec 7 2026, 8:00 AM Eastern: Tighten Up Watchdog

See the prompt Brett pastes into the new session; this file holds the same state.

- Plan Studio plan: tighten-up-watchdog. 84 items: 1-6 new watchdog rules, 7-17 gate rules, 18-75 VPS build rules, 76-84 watchdog settings.
- Items go in through two axHub approvals (jobs 3c927df2-e694-4787-8108-93dca950311d for 1-6, cfd31134-b25f-4df6-9154-1da70a0193f9 for 7-84), expiring about 8:19 and 8:21 AM. If they expired, send them again.
- Item 1 done (check vs all others): keep 1; drop 84 (watchdog files fix builds for unknown sessions, made junk builds B-0008, B-0009, B-0038); change 83 (kill only after slots and log are checked, never off a label); fold 71 into 1; keep 78 (3-min grace). Brett has not decided yet.
- Clashes flagged for later: 7 and 45 are the same rule; 61/62 (headless gets no MCP, no CLAUDE.md) vs 22/39 (read settings and rules from axHub first).
- Related plan, not sent: watchdog-checks-reality-not-labels-slots.
- Sources: axf-console plugin_read gate/rules-list, gate/build-rules-list (doer vps), build_orchestrator_recovery_watchdog_settings.
- Open elsewhere: Phone Connect offline since Nov 27 (no alerts reach Brett); 3 stale rows B-0003, B-0024, B-3522; 7 builds on hold and 4 failed stopped, waiting for Brett's go; viewer menu cut-down on its own branch, not merged.
