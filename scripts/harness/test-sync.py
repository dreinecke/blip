#!/usr/bin/env python3
import os
from pathlib import Path
import tempfile
import unittest

from PyQt6.QtCore import QUrl
from PyQt6.QtGui import QGuiApplication
from PyQt6.QtQml import QQmlComponent, QQmlEngine, QQmlExpression
from PyQt6.QtQuick import QQuickWindow

from build import build


class FrameSubscriptions(unittest.TestCase):
    def setUp(self):
        self.window = QQuickWindow()
        self.view = component.create()
        self.view.setParentItem(self.window.contentItem())
        self.view.setProperty("surfaceOpen", True)
        self.view.setProperty("active", {"chat": "+15551234567"})
        self.assertTrue(self.view.property("inThread"))
        self.signal = self.window.afterSynchronizing
        self.initial = self.window.receivers(self.signal)

    def check_subscriptions(self, count):
        self.assertEqual(self.window.receivers(self.signal) - self.initial, count)

    def snapshot(self, count):
        rows = f"Array({count}).fill({{}})"
        expression = QQmlExpression(engine.rootContext(), self.view,
                                    f"applySnapshot({{ok: true, partial: true, bubbles: {rows}}})")
        expression.evaluate()
        self.assertFalse(expression.hasError(), expression.error().toString())

    def test_replacement_before_sync(self):
        self.snapshot(2)
        self.check_subscriptions(1)
        self.snapshot(3)
        self.check_subscriptions(1)
        self.signal.emit()
        self.check_subscriptions(0)

    def test_window_detached_before_sync(self):
        self.snapshot(2)
        self.check_subscriptions(1)
        self.view.setParentItem(None)
        self.check_subscriptions(0)

    def test_empty_replacement_before_sync(self):
        self.snapshot(2)
        self.check_subscriptions(1)
        self.snapshot(0)
        self.check_subscriptions(0)

    def test_reopen_during_fill(self):
        self.snapshot(80)
        self.signal.emit()
        self.window.frameSwapped.emit()
        self.assertTrue(self.view.property("rendered"))
        self.assertGreater(self.view.property("firstBubble"), 0)
        self.view.setProperty("surfaceOpen", False)
        self.check_subscriptions(0)
        self.view.setProperty("surfaceOpen", True)
        self.check_subscriptions(1)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="blip-sync-") as directory:
        root = Path(directory) / "view"
        build(root)
        os.environ.update(HOME=str(root / "home"), XDG_RUNTIME_DIR=directory,
                          QT_QPA_PLATFORM="offscreen", QT_QUICK_BACKEND="software")
        app = QGuiApplication([])
        engine = QQmlEngine()
        component = QQmlComponent(engine, QUrl.fromLocalFile(str(root / "blip/BlipView.qml")))
        if component.isError():
            raise RuntimeError(component.errorString())
        unittest.main()
