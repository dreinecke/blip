#!/usr/bin/env python3
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from build import HARNESS, build


def main():
    runner = os.getenv("QMLTESTRUNNER", "/usr/lib/qt6/bin/qmltestrunner")
    with tempfile.TemporaryDirectory(prefix="blip-view-") as directory:
        root = Path(directory) / "view"
        build(root)
        (root / "code.ppm").write_text("P3\n1 1\n255\n0 0 0\n")
        for test in HARNESS.glob("tst_*.qml"):
            shutil.copy(test, root)
        env = dict(LANG="C.UTF-8", HOME=str(root / "home"), XDG_RUNTIME_DIR=directory,
                   QT_QPA_PLATFORM="offscreen", QT_QUICK_BACKEND="software",
                   QT_FORCE_STDERR_LOGGING="1", PATH=os.defpath)
        loop = os.getenv("QSG_RENDER_LOOP")
        if loop in ("basic", "threaded"):
            env.update(QT_QUICK_BACKEND="rhi", QSG_RHI_BACKEND="null",
                       QSG_RENDER_LOOP=loop, QSG_INFO="1")
        return subprocess.run([runner, "-input", str(root), *sys.argv[1:]], env=env).returncode


if __name__ == "__main__":
    sys.exit(main())
