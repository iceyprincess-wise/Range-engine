#!/usr/bin/env python3
# Range-engine Round 37 fix-up (f38) — typecheck failure after a366efe.
# Base: main @ a366efe ("Round 37: fix D-116..119, D-131..155, D-157..162").
# Run from the repo root:  cd ~/projects/Range-engine && python3 f38.py
# Root cause (PROVEN): D-144 wrote useRef<number>(() => { ... }()) — an
# arrow-function IIFE without grouping parens. An arrow function is not a
# MemberExpression, so `() => { ... }()` is a syntax error: tsc reported
#   LiveMatrixHub.tsx(83,157): error TS1005: ',' expected.
#   LiveMatrixHub.tsx(83,158): error TS1109: Expression expected.
# Fix: parenthesise the IIFE — (() => { ... })(). One line, one file.
# The 6 research.ts TS2322 errors seen in one sandbox run were an artifact
# of that sandbox resolving @workspace/range-engine to the UNPATCHED base
# lib (symlinked node_modules); with the patched lib resolved, the
# mockup-sandbox AND the api-server both typecheck clean (verified).
# This script never touches WarehousePage.tsx or artifacts/api-server/data/.
import os
import subprocess
import sys

EXPECTED_HEAD = "a366efe"
EXPECTED_HEAD_FULL = "a366efedf17901e747d4cbb20523771f6056a93f"

results = []
mutation_failures = 0


def record(label, status, detail=""):
    results.append((label, status, detail))
    print(f"[{status}] {label}" + (f" — {detail}" if detail else ""))


def precondition(label, ok, detail=""):
    record(label, "PASS" if ok else "WARN", detail)


def replace_exact(path, old, new, label):
    global mutation_failures
    try:
        with open(path, "r", encoding="utf-8") as f:
            content = f.read()
    except FileNotFoundError:
        mutation_failures += 1
        record(label, "FAIL", f"file not found: {path}")
        return
    # Check NEW first: avoids duplicate application on a re-run.
    new_count = content.count(new)
    old_count = content.count(old)
    if new_count >= 1 and old_count == 0:
        record(label, "PASS", "already applied")
        return
    if old_count == 0:
        mutation_failures += 1
        record(label, "FAIL", f"target not found (new present x{new_count}): {path}")
        return
    if old_count > 1:
        mutation_failures += 1
        record(label, "FAIL", f"ambiguous target x{old_count}: {path}")
        return
    content = content.replace(old, new, 1)
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    with open(path, "r", encoding="utf-8") as f:
        check = f.read()
    if check.count(new) == 1 and check.count(old) == 0:
        record(label, "PASS", path)
    else:
        mutation_failures += 1
        record(label, "FAIL", f"verification failed after write: {path}")


def main():
    repo = os.getcwd()
    if not os.path.isdir(os.path.join(repo, "artifacts", "mockup-sandbox")):
        print("FAIL: not the Range-engine repo root (artifacts/mockup-sandbox missing)")
        sys.exit(1)
    try:
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    except Exception:
        head = ""
    precondition("HEAD a366efe", head == EXPECTED_HEAD_FULL or head.startswith(EXPECTED_HEAD),
                 head[:12] if head else "git unavailable")
    try:
        branch = subprocess.check_output(["git", "rev-parse", "--abbrev-ref", "HEAD"], text=True).strip()
    except Exception:
        branch = ""
    precondition("branch main", branch == "main", branch or "git unavailable")
    try:
        status = subprocess.check_output(["git", "status", "--short"], text=True)
        dirty = [l for l in status.splitlines() if l.strip() and "f38.py" not in l]
        precondition("clean tree", len(dirty) == 0,
                     f"{len(dirty)} dirty entries (warning only)" if dirty else "clean")
    except Exception:
        precondition("clean tree", False, "git unavailable")

    target = os.path.join(repo, "artifacts", "mockup-sandbox", "src", "components",
                          "mockups", "range-engine", "LiveMatrixHub.tsx")
    old = "  const lastRefreshAtRef = useRef<number>(() => { try { return Number(localStorage.getItem(LIVE_MATRIX_LAST_REFRESH_KEY) ?? 0) || 0; } catch { return 0; } }());"
    new = "  const lastRefreshAtRef = useRef<number>((() => { try { return Number(localStorage.getItem(LIVE_MATRIX_LAST_REFRESH_KEY) ?? 0) || 0; } catch { return 0; } })());"
    replace_exact(target, old, new,
                  "D-144 LiveMatrixHub :83 parenthesise useRef IIFE (TS1005/TS1109)")

    # Post-write verification: broken pattern gone, fixed pattern present once.
    with open(target, "r", encoding="utf-8") as f:
        content = f.read()
    if "useRef<number>(() =>" in content:
        global mutation_failures
        mutation_failures += 1
        record("verify broken IIFE pattern gone", "FAIL", target)
    else:
        record("verify broken IIFE pattern gone", "PASS", target)

    n_pass = sum(1 for _, s, _ in results if s == "PASS")
    n_fail = mutation_failures
    n_warn = sum(1 for _, s, _ in results if s == "WARN")
    print("")
    print("================ ROUND 37 FIX-UP SUMMARY ================")
    print(f"PASS: {n_pass}  FAIL: {n_fail}  WARN: {n_warn}")
    print("RESULT: " + ("APPLIED — mutation PASS (warnings are non-blocking)."
                         if n_fail == 0 else "NOT applied — see FAIL lines above."))
    print("")
    print("Next:")
    print("rm f38.py")
    print("git status --short")
    print("git diff --stat")
    print("pnpm typecheck")
    print("git add -A")
    print('git commit -m "Round 37 fix-up: parenthesise D-144 useRef IIFE (TS1005)"')
    print("git push origin main")
    sys.exit(0 if n_fail == 0 else 1)


if __name__ == "__main__":
    main()
