"""Offline publisher tests. Signature verification is injected by the caller."""
import hashlib
import json
import plistlib
import runpy
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
api = runpy.run_path(str(ROOT/'src-tauri/src/managed_slot.py'))
pub = runpy.run_path(str(ROOT/'tools/managed_publish.py'))
bundle, res = api['BUNDLE'], api['RES']


def label(n):
    return '0.1.0-beta.5.' + str(n)


def digest(app):
    return hashlib.sha256((app/res/'release.json').read_bytes()).hexdigest()


def authenticate(folder, expected, version):
    api['require'](digest(folder/bundle) == expected == (folder/'build.sig').read_text())
    api['require'](api['version'](folder/bundle) == version)


def swap(a, b):
    # Deterministic stand-in for the macOS atomic directory exchange.
    tmp = a.parent/'tmp'
    a.rename(tmp)
    b.rename(a)
    tmp.rename(b)


class Publication(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.slot, self.new, self.previous, self.copy = [root/k for k in ('slot','new','prior','copy')]
        self.app = root/'installed'/bundle
        self.make(self.app.parent, 56)
        self.policy = dict(installed=self.make(self.copy, 56), staged=self.make(self.slot, 57),
                           candidate=self.make(self.new, 58), installed_version=label(56),
                           prior_version=label(57), version=label(58), rehearsal='a'*64)

    def make(self, path, n):
        app = path/bundle
        (app/res).mkdir(parents=True)
        (app/'Contents/Info.plist').write_bytes(plistlib.dumps(dict(CFBundleShortVersionString=label(n))))
        meta = dict(version=n, folder=str(self.slot), protocol=api['PROTOCOL'])
        file = app/res/'release.json'
        file.write_text(json.dumps(meta))
        if n > 56:
            meta['upgrade'] = api['transition'](self.app, self.slot, app, digest, 'a'*64)
            file.write_text(json.dumps(meta))
        (path/'build.sig').write_text(digest(app))
        return digest(app)

    def authorize(self):
        pub['authorize'](api, self.app, self.slot, self.new, self.copy, self.policy, digest, authenticate)

    def exchange(self):
        return pub['exchange'](api, self.slot, self.new, self.previous, swap, self.authorize, self.restore)

    def restore(self):
        authenticate(self.slot, self.policy['staged'], label(57))

    def test_direct(self):
        with self.exchange():
            with self.assertRaises(BlockingIOError), api['locked'](self.slot):
                self.fail()
        authenticate(self.previous, self.policy['staged'], label(57))
        authenticate(self.copy, self.policy['installed'], label(56))
        with api['locked'](self.slot):
            route = api['selected'](self.app, self.slot, label(56), digest, lambda: label(58))
            self.assertEqual(route['target'], label(58))
            for offer in ('', label(57)):
                with self.assertRaises(ValueError):
                    api['selected'](self.app, self.slot, label(56), digest, lambda: offer)

    def test_bad_review(self):
        for key, value in [('installed_version',label(55)), ('prior_version',label(58)),
                           ('rehearsal','b'*64), ('installed','0'*64), ('candidate','c'*64)]:
            old = self.policy[key]
            self.policy[key] = value
            with self.assertRaises(ValueError), self.exchange():
                self.fail()
            self.policy[key] = old
            self.restore()

    def test_bad_signed_route(self):
        path = self.new/bundle/res/'release.json'
        data = json.loads(path.read_bytes())
        data['upgrade']['installed'] = 'f'*64
        path.write_text(json.dumps(data))
        self.policy['candidate'] = digest(self.new/bundle)
        (self.new/'build.sig').write_text(self.policy['candidate'])
        with self.assertRaises(ValueError), self.exchange():
            self.fail()

    def test_foreign_member_and_tamper(self):
        path = self.slot/'unexpected'
        path.symlink_to(self.new)
        with self.assertRaises(ValueError), self.exchange():
            self.fail()
        path.unlink()
        for folder in (self.slot, self.copy, self.new):
            sig = folder/'build.sig'
            old = sig.read_text()
            sig.write_text('bad')
            with self.assertRaises(ValueError), self.exchange():
                self.fail()
            sig.write_text(old)

    def test_failed_gate(self):
        with self.assertRaises(RuntimeError), self.exchange():
            raise RuntimeError('postflight')
        self.restore()
        self.assertFalse(api['hold'](self.slot).exists())

    def test_crash_recovery(self):
        for step in range(3):
            with api['locked'](self.slot) as fd:
                pub['marker'](api['hold'](self.slot), dict(before=self.slot.stat().st_ino,
                             after=self.new.stat().st_ino), fd)
                if step:
                    swap(self.slot, self.new)
                if step == 2:
                    self.new.rename(self.previous)
            with self.assertRaises(ValueError), api['locked'](self.slot):
                self.fail()
            def recover(expected):
                pub['recover'](api, self.slot, self.new, self.previous, swap,
                               lambda d: authenticate(d, self.policy['staged'], label(57)),
                               lambda d: authenticate(d, expected, label(58)))
            with self.assertRaises(ValueError):
                recover('invalid')
            recover(self.policy['candidate'])
            self.restore()
            if step == 2:
                self.previous.rename(self.new)


if __name__ == '__main__':
    unittest.main()
