#!/usr/bin/env python3
"""Build the C-009 QML interaction harness into a scratch directory.

Creates <dest>/ with:
  shell.qml, StubHost.qml   — from scripts/harness/ (committed)
  blip/                     — a copy of the repo's QML/MJS with every
                              Quickshell / qs.* import rewritten to the mocks
  mocks/                    — the committed mock singletons plus the pure-QML
                              shell chrome components copied live from
                              /usr/share/omarchy/shell (Ui/Commons), imports
                              rewritten the same way
  home/                     — the scratch HOME the view sees

The copy rewrites import lines to use mock processes for every bridge.

Usage: build.py <dest>
"""
import re
import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
HARNESS = REPO / "scripts" / "harness"
SHELL_ROOT = Path("/usr/share/omarchy/shell")

SHELL_MODULES = ("Ui", "Commons")
UI_TYPES = [
    "BorderOverlay", "BorderSurface", "PanelActionButton", "PanelHero",
    "PanelSectionHeader", "PanelSeparator", "PanelToolTip", "TextField",
]
COMMONS_SINGLETONS = ["Border", "Util"]

QT_NAMES = set(
    "Item Rectangle Text Column Row ListView TextField Button MouseArea "
    "Flickable ScrollView Timer Component Repeater TextEdit Label Menu "
    "MenuItem ToolTip Frame SpinBox Dialog Image Loader WheelHandler TapHandler "
    "FocusScope PropertyChanges Connections TextMetrics Shortcut Pane Flow "
    "GridLayout ColumnLayout RowLayout StackLayout BusyIndicator CheckBox "
    "RadioButton Switch Slider TextArea ScrollBar Popup ToolBar ProgressBar "
    "ComboBox Canvas DropArea HoverHandler MultiEffect QtObject "
    "ColorAnimation GradientStop Shape ShapePath PathSvg LinearGradient "
    "Password Backspace PointingHandCursor IbeamCursor SizeFDiagCursor".split()
)


# Invariant: Replace the nested module before its parent prefix. Aliases stay on the import.
TARGETS = {
    "import Quickshell.Io": "mocks/Quickshell/Io",
    "import Quickshell": "mocks/Quickshell",
    "import qs.Commons": "mocks/Commons",
    "import qs.Ui": "mocks/Ui",
}


def rewrite_imports(source: str, dest_root: Path) -> str:
    for module, target in TARGETS.items():
        source = source.replace(module, f'import "file:{dest_root}/{target}"')
    return source


def add_qmldir_entry(qmldir: Path, line: str) -> None:
    text = qmldir.read_text() if qmldir.exists() else ""
    if line not in text:
        qmldir.write_text(text + line)


def copy_component(dest: Path, module: str, name: str, singleton: bool) -> None:
    relative = Path(module) / f"{name}.qml"
    target = dest / "mocks" / relative
    target.write_text(rewrite_imports((SHELL_ROOT / relative).read_text(), dest))
    prefix = "singleton " if singleton else ""
    add_qmldir_entry(target.parent / "qmldir", f"{prefix}{name} 1.0 {name}.qml\n")


def is_singleton(module: str, name: str) -> bool:
    registration = SHELL_ROOT / module / "qmldir"
    if not registration.exists():
        return False
    return any(line.split()[:2] == ["singleton", name] for line in registration.read_text().splitlines())


def missing_components(dest: Path) -> dict[str, str]:
    mocks = dest / "mocks"
    directories = [mocks / module for module in SHELL_MODULES]
    available = {path.stem for folder in [dest / "blip", *directories] for path in folder.glob("*.qml")}
    referenced = set()
    for folder in directories:
        for path in folder.glob("*.qml"):
            referenced.update(re.findall(r"\b([A-Z][A-Za-z0-9]+)\s*(?:\{|:)", path.read_text()))

    missing = {}
    unknown = []
    for name in sorted(referenced - available):
        # Invariant: The shell can supply its own version of a Qt type, including TextField.
        module = next((module for module in SHELL_MODULES if (SHELL_ROOT / module / f"{name}.qml").exists()), None)
        if module:
            missing[name] = module
        elif name not in QT_NAMES:
            unknown.append(name)
    if unknown:
        sys.exit(f"cannot resolve shell chrome referenced by the closure: {', '.join(unknown)}")
    return missing


def copy_shell_components(dest: Path) -> None:
    for name in UI_TYPES:
        copy_component(dest, "Ui", name, False)
    for name in COMMONS_SINGLETONS:
        copy_component(dest, "Commons", name, True)
    shutil.copy(SHELL_ROOT / "Commons" / "BorderGeometry.js", dest / "mocks" / "Commons" / "BorderGeometry.js")

    for _ in range(10):
        missing = missing_components(dest)
        if not missing:
            return
        for name, module in missing.items():
            copy_component(dest, module, name, is_singleton(module, name))
    sys.exit("chrome dependency scan did not reach a fixpoint in 10 rounds")


MARKER = ".blip-harness"


def build(dest: Path) -> None:
    dest = dest.resolve()
    if dest.exists():
        if not (dest / MARKER).exists():
            sys.exit(f"refusing to overwrite {dest}: not a previous harness build")
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    (dest / MARKER).write_text("built by scripts/harness/build.py\n")
    (dest / "home").mkdir()

    shutil.copy(HARNESS / "Shell.qml", dest / "shell.qml")
    shutil.copy(HARNESS / "StubHost.qml", dest / "StubHost.qml")
    shutil.copytree(HARNESS / "mocks", dest / "mocks")
    (dest / "mocks" / "Ui").mkdir(exist_ok=True)

    blip = dest / "blip"
    blip.mkdir()
    for pattern in ("*.qml", "*.mjs"):
        for path in REPO.glob(pattern):
            (blip / path.name).write_text(rewrite_imports(path.read_text(), dest))

    singleton = dest / "mocks" / "Quickshell" / "QuickshellSingleton.qml"
    singleton.write_text(singleton.read_text().replace("__HARNESS_HOME__", str(dest / "home")))
    copy_shell_components(dest)
    print(f"harness built at {dest}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    build(Path(sys.argv[1]))
