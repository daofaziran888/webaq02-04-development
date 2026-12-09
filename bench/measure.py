#!/usr/bin/env python3
"""Measure script transfer bytes for the leveling page in a fresh Chromium profile."""
import json
import sys
import tempfile
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4173/leveling"
PROFILE = sys.argv[2] if len(sys.argv) > 2 else tempfile.mkdtemp(prefix="cr-profile-")

with sync_playwright() as p:
    context = p.chromium.launch_persistent_context(
        user_data_dir=PROFILE,
        executable_path="/usr/bin/chromium",
        headless=True,
        args=["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
    )
    page = context.new_page()
    page.goto(URL, wait_until="networkidle")
    page.wait_for_selector('[data-testid="query"]', timeout=15000)
    page.wait_for_selector('.data-table tbody tr', timeout=15000)
    result = page.evaluate(
        """(profile) => {
            const entries = performance.getEntriesByType('resource')
            const scripts = entries.filter(e => e.initiatorType === 'script' || e.name.endsWith('.js'))
            const sum = (k) => scripts.reduce((a, e) => a + (e[k] || 0), 0)
            return {
                url: location.href,
                profile,
                scripts: scripts.map(e => ({
                    name: e.name.split('/').pop(),
                    transferSize: e.transferSize,
                    encodedBodySize: e.encodedBodySize,
                    decodedBodySize: e.decodedBodySize,
                    initiatorType: e.initiatorType,
                })),
                transferSum: sum('transferSize'),
                encodedSum: sum('encodedBodySize'),
                decodedSum: sum('decodedBodySize'),
                hasQuery: !!document.querySelector('[data-testid="query"]'),
                hasCreate: !!document.querySelector('[data-testid="open-create"]'),
                rowCount: document.querySelectorAll('.data-table tbody tr').length,
                crossOpen: document.querySelector('[data-testid="cross-module-panel"]').open,
                title: document.title,
            }
        }""",
        PROFILE,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    context.close()
